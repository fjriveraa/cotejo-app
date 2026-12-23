// Pruebas de las reglas de dinero (auditoría P0). Correr: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { settleState, figures, tally, sumByCurrency, sumByCurrencyLabel, coveredInstallments } from '../src/lib/settlement.js'
import { installmentState } from '../src/lib/installments.js'
import { progressOf, currentMonthKey } from '../src/lib/outgoing.js'

const nbsp = (s) => s.replace(/\s/g, ' ')

test('1. Parcial: L100 + L100 sobre L1,000 no es pagado', () => {
  const t = tally([{ amount: 100 }, { amount: 100 }], { currency: 'HNL' })
  assert.equal(t.receipts, 2)
  assert.equal(settleState({ required: 1000, confirmed: t.confirmed }), 'partial')
})

test('1. Parcial: L100 confirmado + L900 en revisión no es pagado', () => {
  assert.equal(settleState({ required: 1000, confirmed: 100, review: 900 }), 'review')
})

test('1. Pagado solo cuando lo confirmado cubre el importe', () => {
  assert.equal(settleState({ required: 1000, confirmed: 1000 }), 'paid')
  assert.equal(settleState({ required: 1000, confirmed: 999.99 }), 'partial')
  assert.equal(settleState({ required: null, confirmed: 10 }), 'paid')
  assert.equal(settleState({ required: 1000 }), 'missing')
})

test('1. Cuotas: un abono no completa una cuota', () => {
  assert.equal(coveredInstallments(999, 1000, 4), 0)
  assert.equal(coveredInstallments(1000, 1000, 4), 1)
  const s = installmentState({ expected_amount: 1000, confirmed_amount: 100, review_amount: 900 }, { installments: 4, firstDue: null })
  assert.equal(s.paid, 0)
  assert.equal(s.inReview, true)
})

test('1. Mis pagos: L1 no marca pagada una mensualidad de L1,000', () => {
  const today = `${currentMonthKey()}-05`
  const f = { mode: 'mensual', installment_amount: 1000, currency: 'HNL' }
  const small = progressOf(f, [{ amount: 1, currency: 'HNL', paid_on: today }])
  assert.equal(small.done, false)
  const full = progressOf(f, [{ amount: 400, currency: 'HNL', paid_on: today }, { amount: 600, currency: 'HNL', paid_on: today }])
  assert.equal(full.done, true)
})

test('2. Monedas: L400 + US$25 quedan separados', () => {
  const by = sumByCurrency([{ amount: 400, currency: 'HNL' }, { amount: 25, currency: 'USD' }])
  assert.deepEqual(by, { HNL: 400, USD: 25 })
  assert.equal(nbsp(sumByCurrencyLabel(by)), 'L 400.00 + US$ 25.00')
  const t = tally([{ amount: 400, currency: 'HNL' }, { amount: 25, currency: 'USD' }], { currency: 'HNL' })
  assert.equal(t.confirmed, 400)
  assert.deepEqual(t.other, { USD: 25 })
})

test('2. Carpetas: L1,000 no completa una obligación de US$1,000', () => {
  const f = { mode: 'cuotas', installments: 1, installment_amount: 1000, currency: 'USD' }
  const p = progressOf(f, [{ amount: 1000, currency: 'HNL' }])
  assert.equal(p.done, false)
  assert.equal(p.left, 1000)
  assert.deepEqual(p.other, { HNL: 1000 })
  assert.match(p.detail, /otra moneda/)
})

test('2. Cambiar la moneda de la carpeta no reinterpreta pagos guardados', () => {
  const pays = [{ amount: 1000, currency: 'HNL' }]
  const hnl = progressOf({ mode: 'cuotas', installments: 1, installment_amount: 1000, currency: 'HNL' }, pays)
  const usd = progressOf({ mode: 'cuotas', installments: 1, installment_amount: 1000, currency: 'USD' }, pays)
  assert.equal(hnl.done, true)
  assert.equal(usd.done, false)
})

test('3. Indicadores separados: L100 confirmado + L900 en revisión', () => {
  const f = figures({ required: 1000, confirmed: 100, review: 900, receipts: 2 })
  assert.equal(f.confirmed, 100)
  assert.equal(f.review, 900)
  assert.equal(f.receipts, 2)
  assert.equal(f.unconfirmedBalance, 900)
  assert.equal(f.uncoveredBalance, 0)
  assert.equal(f.state, 'review')
})

test('3. Informe (PDF/Excel): L100 confirmado + L900 en revisión no sale como L1,000 pagado', async () => {
  const { reportRow, reportSection, reportTotals } = await import('../src/lib/groupReport.js')
  const row = reportRow({ display_name: 'B', currency: 'HNL', required_amount: 1000, confirmed_amount: 100, review_amount: 900, submissions_count: 2, pay_state: 'review' })
  assert.equal(row.confirmed, 100)
  assert.equal(row.review, 900)
  assert.equal(row.status, 'rev')
  const other = reportRow({ display_name: 'C', currency: 'HNL', required_amount: 1000, confirmed_amount: 400, review_amount: 0, submissions_count: 2, pay_state: 'partial', other_currency: { USD: 25 } })
  const sec = reportSection('Grupo', 1000, [row, other])
  assert.equal(sec.confirmed, 500)
  assert.equal(sec.review, 900)
  assert.equal(sec.unconfirmedBalance, 1500)
  assert.equal(sec.uncoveredBalance, 600)
  assert.deepEqual(sec.other, { USD: 25 })
  assert.equal(reportTotals([sec]).confirmed, 500)
})

test('Comprobantes: un borrador por destinatario', async () => {
  const { guestDraftKey } = await import('../src/lib/receiptDraft.js')
  const a = guestDraftKey({ orgId: 'org-a' })
  const b = guestDraftKey({ orgId: 'org-b' })
  assert.notEqual(a, b)
  assert.notEqual(guestDraftKey({ orgId: 'org-a', linkCode: 'L1' }), guestDraftKey({ orgId: 'org-a', linkCode: 'L2' }))
  assert.notEqual(guestDraftKey({ orgId: 'org-a', linkCode: 'L1', memberCode: 'm1' }), guestDraftKey({ orgId: 'org-a', linkCode: 'L1', memberCode: 'm2' }))
})

test('Comprobantes: al cambiar la imagen se borran los datos leídos de la anterior', async () => {
  const { clearReceiptFields } = await import('../src/lib/receiptDraft.js')
  const before = { submitterName: 'Juan', submitterContact: '9999', amount: '100', currency: 'USD', referenceRaw: 'REF1', transactionDate: '2026-12-01', originBank: 'BAC', originAccountHolder: 'JUAN', originAccountNumber: '1234', notes: 'hola' }
  const after = clearReceiptFields(before, { currency: 'HNL' })
  assert.equal(after.amount, '')
  assert.equal(after.referenceRaw, '')
  assert.equal(after.transactionDate, '')
  assert.equal(after.currency, 'HNL')
  assert.equal(after.submitterName, 'Juan')
  assert.equal(after.notes, 'hola')
  assert.equal(clearReceiptFields(before, { nameFromReceipt: true }).submitterName, '')
})

test('Comprobantes: el archivo debe ser de la empresa a la que se paga', async () => {
  const { evidenceBelongsTo } = await import('../src/lib/receiptDraft.js')
  assert.equal(evidenceBelongsTo('org-a/x.jpg', 'org-a'), true)
  assert.equal(evidenceBelongsTo('org-a/x.jpg', 'org-b'), false)
  assert.equal(evidenceBelongsTo(null, 'org-b'), true)
})

test('Mis pagos: un pago de L1 no completa una mensualidad de L1,000', async () => {
  const { progressOf } = await import('../src/lib/outgoing.js')
  const d = new Date(); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-10`
  const folder = { mode: 'mensual', currency: 'HNL', installment_amount: 1000 }
  const p1 = progressOf(folder, [{ amount: 1, currency: 'HNL', paid_on: day }])
  assert.equal(p1.done, false)
  assert.match(p1.headline, /de L/)
  assert.equal(progressOf(folder, [{ amount: 1000, currency: 'USD', paid_on: day }]).done, false)
  assert.equal(progressOf(folder, [{ amount: 1000, currency: 'HNL', paid_on: day, link_status: 'not_confirmed' }]).done, false)
  assert.equal(progressOf(folder, [{ amount: 400, currency: 'HNL', paid_on: day }, { amount: 600, currency: 'HNL', paid_on: day }]).done, true)
})

test('Cuotas: un comprobante en revisión no esconde la mora', () => {
  const opts = { installments: 4, firstDue: '2026-01-05', today: '2026-03-10' }
  const s = installmentState({ expected_amount: 1000, confirmed_amount: 0, review_amount: 1 }, opts)
  assert.equal(s.due, 3)
  assert.equal(s.late, true)
  assert.equal(s.key, 'late')
  assert.equal(s.overdue, 3000)
  assert.match(nbsp(s.label), /debe 3 cuotas · L 1\.00 en revisión/)
  // Si lo que está en revisión cubriría lo vencido, se agrupa como "en revisión" pero sigue diciendo que debe.
  const c = installmentState({ expected_amount: 1000, confirmed_amount: 0, review_amount: 3000 }, opts)
  assert.equal(c.key, 'review')
  assert.equal(c.late, true)
  assert.match(c.label, /debe 3 cuotas/)
  // Sin mora, sigue igual.
  assert.equal(installmentState({ expected_amount: 1000, confirmed_amount: 3000, review_amount: 500 }, opts).key, 'review')
})

test('Centavos: L1,000 en 6 o 3 cuotas suma exacto y se completa con L1,000', async () => {
  const { splitCents } = await import('../src/lib/settlement.js')
  const { progressOf } = await import('../src/lib/outgoing.js')
  const six = splitCents(1000, 6)
  assert.deepEqual(six, [166.67, 166.67, 166.67, 166.67, 166.66, 166.66])
  assert.equal(Math.round(six.reduce((a, b) => a + b, 0) * 100), 100000)
  assert.equal(Math.round(splitCents(1000, 3).reduce((a, b) => a + b, 0) * 100), 100000)
  const f = { mode: 'cuotas', installments: 6, installment_amount: 166.67, plan_total: 1000, currency: 'HNL' }
  const pays = six.map((amount) => ({ amount, currency: 'HNL' }))
  const p = progressOf(f, pays)
  assert.equal(p.done, true)
  assert.equal(p.left, 0)
  assert.equal(p.headline, '6 de 6 pagos')
  // Carpetas viejas sin plan_total siguen funcionando con cada × N.
  assert.equal(progressOf({ ...f, plan_total: null }, [{ amount: 1000.02, currency: 'HNL' }]).done, true)
})

test('Fechas: a las 6:01 p. m. del 31 de diciembre en Honduras sigue siendo 31', async () => {
  const { hnToday, hnDaysAgo, hnMonthKey, hnDateOf } = await import('../src/lib/dates.js')
  const t = new Date('2027-01-01T00:01:00Z') // 31 dic 6:01 p. m. en Honduras
  assert.equal(hnToday(t), '2026-12-31')
  assert.equal(hnMonthKey(0, t), '2026-12')
  assert.equal(hnMonthKey(1, t), '2027-01')
  assert.equal(hnDaysAgo(30, t), '2026-12-01')
  assert.equal(hnDateOf('2027-01-01T05:59:00Z'), '2026-12-31')
  assert.equal(hnDateOf('2027-01-01T06:00:00Z'), '2027-01-01')
})

test('Informes de cobro: los integrantes inactivos no entran, igual que en la pantalla', async () => {
  const { reportRow, reportSection } = await import('../src/lib/groupReport.js')
  const members = [
    { display_name: 'Ana', active: true, expected_amount: 100, confirmed_amount: 100, review_amount: 0, currency: 'HNL' },
    { display_name: 'Beto (inactivo)', active: false, expected_amount: 100, confirmed_amount: 0, review_amount: 0, currency: 'HNL' }
  ]
  const sec = reportSection('Grupo', 100, members.map((m) => reportRow(m, { amount: 100 })))
  assert.equal(sec.rows.length, 1)
  assert.equal(sec.rows[0].name, 'Ana')
  assert.equal(sec.obligation, 100)
})

test('Inicio de sesión: distingue contraseña incorrecta, sin conexión y servicio caído', async () => {
  const { authErrorKind, authErrorMessage } = await import('../src/lib/authErrors.js')
  assert.equal(authErrorKind({ code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' }, { online: true }), 'credentials')
  assert.equal(authErrorKind({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }, { online: true }), 'offline')
  assert.equal(authErrorKind({ status: 400, message: 'x' }, { online: false }), 'offline')
  assert.equal(authErrorKind({ status: 503, message: 'Service Unavailable' }, { online: true }), 'service')
  assert.equal(authErrorKind({ status: 504, message: 'Gateway Timeout' }, { online: true }), 'service')
  assert.equal(authErrorKind({ status: 429, code: 'over_request_rate_limit' }, { online: true }), 'rate')
  assert.equal(authErrorKind({ code: 'email_not_confirmed', status: 400 }, { online: true }), 'unconfirmed')
  assert.equal(authErrorMessage(null), null)
  assert.match(authErrorMessage({ status: 503 }, { online: true }), /no está disponible/)
  assert.match(authErrorMessage({ name: 'AuthRetryableFetchError' }, { online: true }), /No hay conexión/)
})

test('Inicio de sesión: un 503 marcado como reintentable es servicio caído, no falta de conexión', async () => {
  const { authErrorKind } = await import('../src/lib/authErrors.js')
  assert.equal(authErrorKind({ name: 'AuthRetryableFetchError', status: 503, message: 'Service Unavailable' }, { online: true }), 'service')
})

test('Mensajes claros: lo técnico del servidor se cambia, lo nuestro en español se deja', async () => {
  const { friendlyServerMessage, userMessage, makeFriendlyFetch, MSG } = await import('../src/lib/friendlyErrors.js')
  assert.equal(friendlyServerMessage({ code: 'P0001', message: 'Día no válido: elige un día del 1 al 28.' }), 'Día no válido: elige un día del 1 al 28.')
  assert.match(friendlyServerMessage({ code: 'P0001', message: 'separation_of_duties: same user' }), /otra persona del equipo/)
  assert.equal(friendlyServerMessage({ code: 'P0001', message: 'payment_not_found' }), 'No encontramos ese pago. Actualiza la lista.')
  assert.equal(friendlyServerMessage({ code: '23505', message: 'duplicate key value violates unique constraint "x"', status: 409 }), MSG.duplicate)
  assert.equal(friendlyServerMessage({ code: '42501', message: 'permission denied for table x', status: 403 }), MSG.forbidden)
  assert.equal(friendlyServerMessage({ code: '23514', message: 'new row violates check constraint', status: 400 }), MSG.data)
  assert.equal(friendlyServerMessage({ code: 'PGRST301', message: 'JWT expired', status: 401 }), MSG.session)
  assert.equal(friendlyServerMessage({ status: 413, error: 'Payload too large', message: 'The object exceeded the maximum allowed size' }), MSG.tooBig)
  assert.equal(friendlyServerMessage({ status: 400, error: 'invalid_mime_type', message: 'mime type text/html is not supported' }), MSG.file)
  assert.equal(friendlyServerMessage({ code: 'XX000', message: 'internal error', status: 500 }), MSG.generic)
  assert.equal(userMessage({ message: 'Edge Function returned a non-2xx status code' }, 'No se pudo leer.'), 'No se pudo leer.')
  assert.equal(userMessage({ message: 'Sin conexión: Revisa tu conexión e intenta nuevamente.' }), MSG.offline)
  assert.equal(userMessage({ message: 'Failed to send a request to the Edge Function' }), MSG.offline)
  assert.equal(userMessage({ name: 'AuthApiError', code: 'user_already_exists', status: 422, message: 'User already registered' }), 'Ya existe una cuenta con ese correo. Ingresa o recupera tu contraseña.')
  assert.equal(userMessage({ message: 'Object not found' }, 'No se pudo abrir.'), 'No se pudo abrir.')
  assert.equal(userMessage({ message: 'Ese comprobante era para otro destinatario.' }), 'Ese comprobante era para otro destinatario.')
  assert.equal(userMessage(null, 'x'), 'x')

  // El fetch del cliente: cambia el mensaje, conserva el código.
  const body = { code: '23505', message: 'duplicate key value violates unique constraint', details: 'Key (evidence_path)' }
  const f = makeFriendlyFetch(async () => new Response(JSON.stringify(body), { status: 409, headers: { 'content-type': 'application/json' } }))
  const res = await f('https://x.supabase.co/rest/v1/payment_records', {})
  const j = await res.json()
  assert.equal(res.status, 409)
  assert.equal(j.code, '23505')
  assert.equal(j.message, MSG.duplicate)
  const own = makeFriendlyFetch(async () => new Response(JSON.stringify({ code: 'P0001', message: 'No autorizado' }), { status: 400, headers: { 'content-type': 'application/json' } }))
  assert.equal((await (await own('https://x.supabase.co/rest/v1/rpc/x', {})).json()).message, 'No autorizado')
  const auth = makeFriendlyFetch(async () => new Response(JSON.stringify({ code: 'invalid_credentials', msg: 'Invalid login credentials' }), { status: 400, headers: { 'content-type': 'application/json' } }))
  assert.equal((await (await auth('https://x.supabase.co/auth/v1/token', {})).json()).msg, 'Invalid login credentials')
  const down = makeFriendlyFetch(async () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(down('https://x.supabase.co/rest/v1/x', {}), (e) => e.name === 'Sin conexión' && e.message === MSG.offline)
  await assert.rejects(down('https://x.supabase.co/auth/v1/token', {}), (e) => e instanceof TypeError)
})

test('borrador recuperado: la fecha se vuelve a revisar', async () => {
  const { dateConcern } = await import('../src/lib/dateSanity.js')
  const ref = new Date('2026-12-23T12:00:00')
  assert.equal(dateConcern('2026-12-20', ref), null)
  assert.equal(dateConcern('', ref), null)
  assert.deepEqual(dateConcern('2026-09-01', ref), { kind: 'old', date: '2026-09-01', daysAgo: 113 })
  assert.equal(dateConcern('2027-01-10', ref).kind, 'future')
  assert.equal(dateConcern('2026-12-25', ref), null) // margen de 2 días
})
