import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../hooks/useAuth'
import { bankNamesForCountry, DEFAULT_COUNTRY } from '../lib/banks'
import { isPlausibleTransactionDate, dateConcern, parseLocalDate } from '../lib/dateSanity'
import { money } from '../lib/settlement'
import Spinner from '../components/Spinner'
import { Link } from 'react-router-dom'
import SaveDestination, { guessKind, NEW_PAYER } from '../components/SaveDestination'

const OTHER = '__other__'

const emptyForm = {
  amount: '',
  currency: 'HNL',
  receiving_account_id: '',
  manual_bank: '',
  reference_raw: '',
  transaction_date: '',
  origin_bank: '',
  origin_account_holder: '',
  origin_account_number: '',
  destination_account_holder: '',
  notes: '',
  customer_waiting: false
}

import { useStoredState, clearStored } from '../hooks/useDraft'
import ReceiptAlerts from '../components/ReceiptAlerts'
import RecentRecords from '../components/RecentRecords'
import { userMessage } from '../lib/friendlyErrors'

const STATUS_TEXT = {
  pending: 'Por confirmar',
  under_review: 'En revisión',
  confirmed_manual: 'Confirmado',
  not_found: 'No encontrado en el banco',
  rejected: 'Rechazado',
  voided: 'Anulado',
}

export default function EmployeeDashboard() {
  // Un solo envío a la vez (ver el envío más abajo).
  const sendingRef = useRef(false)
  const { membership } = useAuth()
  const country = membership?.organizations?.country || DEFAULT_COUNTRY
  const bankOptions = bankNamesForCountry(country)
  const [accounts, setAccounts] = useState([])
  // Lo que se va llenando se guarda en el teléfono (si la app se cierra al cambiar de app, sigue ahí).
  const draftKey = membership ? `reg:${membership.organization_id}` : null
  const [form, setForm] = useStoredState(draftKey && `${draftKey}:form`, emptyForm)
  const [showMore, setShowMore] = useStoredState(draftKey && `${draftKey}:more`, false)
  const [fileName, setFileName] = useStoredState(draftKey && `${draftKey}:fileName`, '')
  const [previewUrl, setPreviewUrl] = useState('')
  const [manual, setManual] = useStoredState(draftKey && `${draftKey}:manual`, false)
  const started = Boolean(fileName) || manual
  const hasExtraDetails = Boolean(form.origin_account_holder || form.origin_account_number || form.origin_bank || form.destination_account_holder || form.notes)
  const [file, setFile] = useState(null)
  // Cada foto nueva invalida la lectura de la anterior que aún esté en curso.
  const fileSeq = useRef(0)
  const [evidencePath, setEvidencePath] = useStoredState(draftKey && `${draftKey}:path`, null)
  const [extraction, setExtraction] = useStoredState(draftKey && `${draftKey}:extraction`, null)
  const [aiStatus, setAiStatus] = useState('idle') // idle | uploading | analyzing | done | error | skipped
  const [aiMessage, setAiMessage] = useState(null)
  const [dateWarning, setDateWarning] = useState(null)
  const [fileHash, setFileHash] = useStoredState(draftKey && `${draftKey}:hash`, null)
  const [check, setCheck] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(null)
  const [recentKey, setRecentKey] = useState(0)
  const canChooseDest = ['propietario', 'admin', 'contador'].includes(membership?.role)
  // Igual que el Historial: quien puede confirmar pagos ve los de toda la cuenta.
  const seesAll = ['propietario', 'admin', 'contador', 'supervisor', 'auditor'].includes(membership?.role)
  const [dest, setDest] = useStoredState(draftKey && `${draftKey}:dest`, { kind: 'cobro' })
  // Primero: ¿entró o salió dinero? Solo quien puede guardar salidas lo elige;
  // los demás registran entradas.
  const askDirection = canChooseDest && !dest.chosen && !started
  const [guessedKind, setGuessedKind] = useState(null)
  useEffect(() => { if (!started) setGuessedKind(null) }, [started])
  const [savedLink, setSavedLink] = useState(null)

  useEffect(() => {
    if (!membership) return
    loadAccounts()
    setRecentKey((k) => k + 1)
  }, [membership])

  // Si se recuperó un comprobante a medio registrar, se vuelve a mostrar su imagen.
  useEffect(() => {
    if (!evidencePath || previewUrl) return
    let off = false
    supabase.storage.from('evidence').createSignedUrl(evidencePath, 900).then(({ data }) => {
      if (!off && data?.signedUrl && /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(evidencePath)) setPreviewUrl(data.signedUrl)
    })
    if (aiStatus === 'idle') { setAiStatus('done'); setAiMessage('Recuperamos lo que estabas registrando. Revísalo antes de enviar.') }
    const c = dateConcern(form.transaction_date)
    if (c) setDateWarning(c.kind === 'future' ? 'La fecha es posterior a hoy — revísala.' : `La fecha es de hace ${c.daysAgo} días — confirma que sea correcta.`)
    if (!fileName) setFileName('comprobante')
    return () => { off = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evidencePath])

  // Busca el comprobante en todo el historial y en otras cuentas de Cotejo
  // en cuanto hay referencia, monto o fecha (o la huella de la imagen).
  useEffect(() => {
    if (!membership || (!form.reference_raw && !fileHash)) { setCheck(null); return }
    let off = false
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc('check_receipt', {
        p_org: membership.organization_id,
        p_reference: form.reference_raw || null,
        p_bank: null,
        p_amount: form.amount ? Number(form.amount) : null,
        p_date: form.transaction_date || null,
        p_holder: form.origin_account_holder || null,
        p_file_hash: fileHash || null
      })
      if (!off) setCheck(data || null)
    }, 500)
    return () => { off = true; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [membership?.organization_id, form.reference_raw, form.amount, form.transaction_date, form.origin_account_holder, fileHash])

  async function loadAccounts() {
    const { data, error } = await supabase
      .from('receiving_accounts')
      .select('id, bank, alias, last4')
      .eq('organization_id', membership.organization_id)
      .eq('active', true)
      .order('bank')

    if (!error) {
      const list = data || []
      setAccounts(list)
      // Con una sola cuenta receptora no hay nada que elegir -- se asigna sola
      // y no se le pregunta nada a quien registra el pago.
      if (list.length === 1) {
        setForm((prev) => (prev.receiving_account_id ? prev : { ...prev, receiving_account_id: list[0].id }))
      }
    }
  }

  function updateField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function resetEvidence() {
    setFileHash(null)
    setCheck(null)
    setFile(null)
    setEvidencePath(null)
    setExtraction(null)
    setAiStatus('idle')
    setAiMessage(null)
    setDateWarning(null)
    setDest({ kind: 'cobro' })
  }

  function normalize(str) {
    return (str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .trim()
  }

  function bankMatches(registeredBank, detectedBank) {
    const a = normalize(registeredBank)
    const b = normalize(detectedBank)
    if (!a || !b) return false
    return a === b || a.includes(b) || b.includes(a)
  }

  // Decide a qué cuenta registrada corresponde el comprobante. Reglas:
  // - Con últimos 4 dígitos: tienen que coincidir los 4 dígitos Y, si el
  //   comprobante trae banco, también el banco (antes bastaba con uno de los
  //   dos, y un pago a otra cuenta del mismo banco pasaba como válido).
  // - Sin banco pero con últimos 4: si solo una cuenta registrada termina en
  //   esos dígitos, se toma el banco de ese registro.
  // - Solo banco: se elige únicamente si la empresa tiene una sola cuenta ahí;
  //   con varias se deja que la persona escoja en vez de adivinar la primera.
  function resolveReceivingAccount(data) {
    const last4 = (data.account_last4 || '').trim()
    const bank = (data.bank || '').trim()

    if (last4) {
      const byLast4 = accounts.filter((a) => a.last4 === last4)
      const compatible = bank ? byLast4.filter((a) => bankMatches(a.bank, bank)) : byLast4
      if (compatible.length === 1) return { match: compatible[0], conflict: false }
      if (compatible.length > 1) return { match: null, conflict: false }
      return { match: null, conflict: true }
    }

    if (bank) {
      const byBank = accounts.filter((a) => bankMatches(a.bank, bank))
      if (byBank.length === 1) return { match: byBank[0], conflict: false }
      if (byBank.length > 1) return { match: null, conflict: false }
      return { match: null, conflict: true }
    }

    return { match: null, conflict: false }
  }

  function applyExtraction(data) {
    if (!data) return
    // Si la fecha que detectó la IA no es creíble (año equivocado, futura,
    // etc.), mejor dejar el campo vacío que autocompletar algo mal — así
    // quien registra nota que falta y la escribe a mano, en vez de confiar
    // sin querer en un dato erróneo que además se usa para ordenar la cola.
    if (data.transaction_date && !isPlausibleTransactionDate(data.transaction_date)) {
      setDateWarning(`La IA detectó ${data.transaction_date} como fecha, pero no parece correcta — revísala y corrígela a mano.`)
      data = { ...data, transaction_date: null }
    }
    setForm((prev) => {
      const next = { ...prev }
      if (data.amount && !prev.amount) next.amount = String(data.amount)
      if (data.currency && (data.currency === 'HNL' || data.currency === 'USD')) next.currency = data.currency
      if (data.reference_raw && !prev.reference_raw) next.reference_raw = data.reference_raw
      if (data.transaction_date && !prev.transaction_date) next.transaction_date = data.transaction_date
      if (data.origin_bank && !prev.origin_bank) next.origin_bank = data.origin_bank
      if (data.origin_account_holder && !prev.origin_account_holder) next.origin_account_holder = data.origin_account_holder
      if (data.origin_account_number && !prev.origin_account_number) next.origin_account_number = data.origin_account_number
      if (data.destination_account_holder && !prev.destination_account_holder) next.destination_account_holder = data.destination_account_holder

      const resolved = resolveReceivingAccount(data)
      const guess = guessKind({
        orgName: membership?.organizations?.name,
        originHolder: data.origin_account_holder,
        destHolder: data.destination_account_holder,
        destIsMine: Boolean(resolved.match)
      })
      setGuessedKind(guess)
      setDest((d) => d.touched ? d : { ...d, kind: guess })
      if (resolved.match) {
        // Si hay registro de la cuenta, el banco sale del registro aunque el
        // comprobante no lo muestre (o lo muestre escrito distinto).
        next.receiving_account_id = resolved.match.id
      } else if (resolved.conflict) {
        // El comprobante apunta a una cuenta que no es de la empresa: o el
        // banco no coincide con esos últimos 4 dígitos, o no existe.
        next.receiving_account_id = OTHER
        next.manual_bank = data.bank || ''
      }
      return next
    })
  }

  async function handleFileChange(e) {
    const selected = e.target.files?.[0] ?? null
    const seq = ++fileSeq.current
    const stale = () => seq !== fileSeq.current
    // Si ya había un comprobante, sus datos leídos se borran: la nueva foto
    // vuelve a llenarlos (antes quedaban el monto y la referencia viejos).
    if (file || evidencePath || extraction) {
      setForm((prev) => ({ ...prev, amount: '', reference_raw: '', transaction_date: '', origin_bank: '',
        origin_account_holder: '', origin_account_number: '', destination_account_holder: '', manual_bank: '',
        currency: 'HNL', receiving_account_id: accounts.length === 1 ? accounts[0].id : '' }))
    }
    resetEvidence()
    if (!selected) return
    setFile(selected)
    selected.arrayBuffer()
      .then((b) => crypto.subtle.digest('SHA-256', b))
      .then((d) => { if (!stale()) setFileHash(Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, '0')).join('')) })
      .catch(() => { if (!stale()) setFileHash(null) })

    if (!selected.type.startsWith('image/')) {
      // PDFs u otros formatos: se sube pero no se analiza con IA.
      setAiStatus('skipped')
      setAiMessage('Este archivo no se puede leer automáticamente. Completa los datos a mano.')
    }

    try {
      setAiStatus('uploading')
      setAiMessage('Subiendo comprobante...')
      const ext = selected.name.split('.').pop()
      const path = `${membership.organization_id}/${crypto.randomUUID()}.${ext}`
      const { error: uploadError } = await supabase.storage.from('evidence').upload(path, selected, { upsert: false })
      if (uploadError) throw uploadError
      if (stale()) return
      setEvidencePath(path)

      if (!selected.type.startsWith('image/')) {
        return
      }

      setAiStatus('analyzing')
      setAiMessage('Leyendo comprobante con IA...')
      const { data: fnData, error: fnError } = await supabase.functions.invoke('analyze-payment-evidence', {
        body: { path }
      })

      if (stale()) return
      if (fnError) throw fnError
      if (fnData?.extraction) {
        setExtraction(fnData.extraction)
        applyExtraction(fnData.extraction)
        setAiStatus('done')
        setAiMessage('Datos detectados automáticamente. Revísalos antes de enviar.')
      } else {
        setAiStatus('skipped')
        setAiMessage('No se pudieron detectar datos automáticamente. Completa los campos a mano.')
      }
    } catch (err) {
      if (stale()) return
      console.error('Error analizando comprobante:', err)
      setAiStatus('error')
      setAiMessage('No se pudo leer el comprobante con IA. Completa los datos a mano; el archivo ya quedó guardado.')
    }
  }

  // Cancela la subida o la lectura en curso y vuelve a pedir la foto. Lo que
  // llegue después de la foto cancelada se ignora (fileSeq).
  function cancelEvidence() {
    fileSeq.current += 1
    setForm((prev) => ({ ...prev, amount: '', reference_raw: '', transaction_date: '', origin_bank: '',
      origin_account_holder: '', origin_account_number: '', destination_account_holder: '', manual_bank: '',
      currency: 'HNL', receiving_account_id: accounts.length === 1 ? accounts[0].id : '' }))
    resetEvidence()
    setFileName('')
    setPreviewUrl((old) => { if (old && old.startsWith('blob:')) URL.revokeObjectURL(old); return '' })
  }
  const busyEvidence = aiStatus === 'uploading' || aiStatus === 'analyzing'
  // Con la foto leída se muestra un resumen corto; los campos se abren solo
  // para corregir. Sin foto (o si no se pudo leer) se llenan a mano.
  const [editing, setEditing] = useState(false)
  useEffect(() => { if (aiStatus !== 'done') setEditing(false) }, [aiStatus])
  const readMode = aiStatus === 'done' && !editing && !manual && Number(form.amount) > 0

  const selectedAccount = accounts.find((a) => a.id === form.receiving_account_id)
  const needsManualBank = form.receiving_account_id === OTHER

  function clearAfterSave() {
    setForm(emptyForm)
    setShowMore(false)
    setFileName('')
    setManual(false)
    setPreviewUrl((old) => { if (old && old.startsWith('blob:')) URL.revokeObjectURL(old); return '' })
    resetEvidence()
    setRecentKey((k) => k + 1)
  }

  // Cancelar: bota el registro recuperado o en curso y deja Registrar limpio,
  // también lo guardado en el teléfono. En vez de preguntar "¿seguro?", se
  // ofrece Deshacer unos segundos.
  const [discarded, setDiscarded] = useState(null)
  const undoTimer = useRef(null)
  function forgetDiscarded(snap) {
    if (snap?.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(snap.previewUrl)
  }
  function discardDraft() {
    if (submitting) return
    fileSeq.current += 1
    const snap = { form, showMore, fileName, manual, evidencePath, extraction, fileHash, dest, previewUrl, file, aiStatus, aiMessage, dateWarning, editing }
    clearTimeout(undoTimer.current)
    setDiscarded((old) => { forgetDiscarded(old); return snap })
    undoTimer.current = setTimeout(() => setDiscarded((old) => { forgetDiscarded(old); return null }), 8000)
    setForm(accounts.length === 1 ? { ...emptyForm, receiving_account_id: accounts[0].id } : emptyForm)
    setShowMore(false)
    setFileName('')
    setManual(false)
    setPreviewUrl('')
    resetEvidence()
    setEditing(false)
    setError(null)
    setSuccess(null)
    setSavedLink(null)
    if (draftKey) clearStored(draftKey)
  }
  function undoDiscard() {
    const s = discarded
    if (!s) return
    clearTimeout(undoTimer.current)
    setDiscarded(null)
    setForm(s.form); setShowMore(s.showMore); setFileName(s.fileName); setManual(s.manual)
    setEvidencePath(s.evidencePath); setExtraction(s.extraction); setFileHash(s.fileHash); setDest(s.dest)
    setPreviewUrl(s.previewUrl); setFile(s.file); setAiStatus(s.aiStatus); setAiMessage(s.aiMessage)
    setDateWarning(s.dateWarning); setEditing(s.editing)
  }
  useEffect(() => () => clearTimeout(undoTimer.current), [])
  // Si empieza otro registro, ya no hay nada que deshacer.
  useEffect(() => { if (started && discarded) setDiscarded((old) => { forgetDiscarded(old); return null }) }, [started])
  // Con el aviso de repetido, botarlo pasa a ser la acción principal.
  const isRepeat = Boolean(check?.same_org?.length || check?.elsewhere?.count > 0)

  // Un solo envío a la vez: dos toques rápidos (o con conexión lenta) no
  // guardan el pago dos veces. El estado de React tarda un momento en
  // desactivar el botón; esta marca es inmediata.
  async function handleSubmit(e) {
    e?.preventDefault?.()
    if (sendingRef.current) return
    sendingRef.current = true
    try { await handleSubmitOnce(e) } finally { sendingRef.current = false }
  }

  async function handleSubmitOnce(e) {
    e.preventDefault()
    setError(null)
    setSuccess(null)

    if (!form.amount || Number(form.amount) <= 0) {
      setError('Ingresa un monto válido.')
      return
    }
    if (dateConcern(form.transaction_date)?.kind === 'future') {
      setError('La fecha del comprobante no puede ser posterior a hoy. Revísala.')
      return
    }
    setSavedLink(null)

    if (canChooseDest && dest.kind === 'pago') {
      if (!dest.folderId && !(dest.newFolderName || '').trim()) { setError('Elige un grupo o escribe el nombre de uno nuevo.'); return }
      setSubmitting(true)
      try {
        let folderId = dest.folderId
        if (!folderId) {
          const { data: f, error: fErr } = await supabase.from('outgoing_folders').insert({
            organization_id: membership.organization_id, created_by: membership.id,
            name: dest.newFolderName.trim(), payee_name: form.destination_account_holder || null,
            mode: 'libre', currency: form.currency
          }).select('id').single()
          if (fErr) throw fErr
          folderId = f.id
          // Si lo siguiente falla y se reintenta, se usa esta carpeta y no se crea otra.
          setDest((d) => ({ ...d, folderId: f.id, newFolderName: '' }))
        }
        const { error: pErr } = await supabase.from('outgoing_payments').insert({
          folder_id: folderId, organization_id: membership.organization_id, created_by: membership.id,
          amount: Number(form.amount), currency: form.currency,
          paid_on: form.transaction_date || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Tegucigalpa' }),
          reference: form.reference_raw || null, note: form.notes || null,
          evidence_path: evidencePath, extraction
        })
        // 23505: ese mismo comprobante ya quedó guardado (un intento anterior sí llegó).
        if (pErr && pErr.code !== '23505') throw pErr
        setSuccess('Guardado en Salidas.')
        setSavedLink(`/pagos/${folderId}`)
        clearAfterSave()
      } catch (err) {
        console.error(err)
        setError('No se pudo guardar en Salidas. Inténtalo de nuevo.')
      } finally {
        setSubmitting(false)
      }
      return
    }

    if (canChooseDest && dest.kind === 'cobro' && dest.groupId) {
      const newPayer = dest.memberId === NEW_PAYER
      if (!dest.memberId) { setError('Elige quién pagó en el grupo, o quita el grupo.'); return }
      if (newPayer && !(dest.payerName || '').trim()) { setError('Escribe el nombre de quien pagó.'); return }
      setSubmitting(true)
      try {
        let groupPath = null
        if (evidencePath) {
          groupPath = `${membership.organization_id}/${crypto.randomUUID()}.${evidencePath.split('.').pop()}`
          const { error: cErr } = await supabase.storage.from('evidence').copy(evidencePath, groupPath, { destinationBucket: 'guest-evidence' })
          // Sin la copia no hay comprobante en el grupo: mejor avisar que guardar sin foto.
          if (cErr) throw cErr
        }
        const { data: gData, error: gErr } = await supabase.rpc('register_manual_group_payment', {
          p_group_id: dest.groupId, p_member_id: newPayer ? null : dest.memberId, p_payer_name: newPayer ? dest.payerName.trim() : null, p_amount: Number(form.amount),
          p_transaction_date: form.transaction_date || null, p_notes: form.notes || null,
          p_evidence_path: groupPath, p_currency: form.currency,
          // Datos del comprobante: con foto queda por revisar, ordenado por la
          // cuenta donde cayó y con la revisión de repetidos.
          p_reference_raw: form.reference_raw || null, p_origin_bank: form.origin_bank || null,
          p_origin_account_holder: form.origin_account_holder || null, p_origin_account_number: form.origin_account_number || null,
          p_file_hash: fileHash || null,
          p_detected_bank: (needsManualBank ? form.manual_bank : selectedAccount?.bank) || null,
          p_detected_account_last4: needsManualBank ? null : (selectedAccount?.last4 || null)
        })
        if (gErr) throw gErr
        setSuccess(gData?.pending ? 'Guardado en el grupo. Queda por confirmar: revísalo en tu banca.' : 'Entrada registrada y confirmada en el grupo.')
        setSavedLink(`/grupos/${dest.groupId}`)
        clearAfterSave()
      } catch (err) {
        console.error(err)
        setError(userMessage(err, 'No se pudo registrar en el grupo.'))
      } finally {
        setSubmitting(false)
      }
      return
    }

    const bank = needsManualBank ? form.manual_bank.trim() : selectedAccount?.bank
    if (!bank) {
      setError('Indica el banco (elige una cuenta o escribe el nombre del banco).')
      return
    }

    setSubmitting(true)
    try {
      const { error: insertError } = await supabase.from('payment_records').insert({
        organization_id: membership.organization_id,
        branch_id: membership.branch_scope?.[0] ?? null,
        created_by: membership.id,
        receiving_account_id: needsManualBank ? null : (form.receiving_account_id || null),
        bank,
        account_last4: needsManualBank ? null : (selectedAccount?.last4 ?? null),
        routing_reason: needsManualBank ? 'Banco indicado manualmente por el colaborador' : null,
        amount: Number(form.amount),
        currency: form.currency,
        reference_raw: form.reference_raw || null,
        transaction_date: form.transaction_date || null,
        origin_bank: form.origin_bank || null,
        origin_account_holder: form.origin_account_holder || null,
        origin_account_number: form.origin_account_number || null,
        destination_account_holder: form.destination_account_holder || null,
        notes: form.notes || null,
        evidence_path: evidencePath,
        file_hash: fileHash || null,
        extraction: extraction,
        customer_waiting: form.customer_waiting,
        verification_status: 'pending',
        processing_status: extraction ? 'ready' : (evidencePath ? 'needs_information' : 'needs_information')
      })

      if (insertError && insertError.code !== '23505') throw insertError

      setSuccess('Comprobante registrado. Revisa en tu banca en línea que llegó y confírmalo en Por confirmar.')
      clearAfterSave()
    } catch (err) {
      console.error(err)
      setError(userMessage(err, 'No se pudo registrar el pago.'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="container">
      <h2 style={{ marginTop: 0 }}>Registrar comprobante</h2>

      <input
        id="file"
        className="visually-hidden"
        type="file"
        accept="image/*,application/pdf"
        onChange={(e) => {
          const f = e.target.files?.[0]
          // Si se cerró el selector sin elegir (o el teléfono no pudo cargar la
          // foto), se conserva lo que había.
          if (!f) return
          setFileName(f.name || 'comprobante')
          setPreviewUrl((old) => { if (old && old.startsWith('blob:')) URL.revokeObjectURL(old); return f && f.type.startsWith('image/') ? URL.createObjectURL(f) : '' })
          handleFileChange(e)
          e.target.value = ''
        }}
      />

      <div className="capture-steps" aria-label="Pasos">
        {canChooseDest && <>
          <span className={askDirection ? 'on' : 'done'}><i>{askDirection ? '1' : '✓'}</i>{askDirection ? 'Entró o salió' : dest.kind === 'pago' ? 'Salida' : 'Entrada'}</span>
          <span className="capture-steps-line" aria-hidden="true" />
        </>}
        <span className={started ? 'done' : askDirection ? '' : 'on'}><i>{started ? '✓' : canChooseDest ? '2' : '1'}</i>Foto</span>
        <span className="capture-steps-line" aria-hidden="true" />
        <span className={started ? 'on' : ''}><i>{canChooseDest ? '3' : '2'}</i>Revisa</span>
      </div>

      {!started && discarded && (
        <p className="save-ok is-muted" role="status">Registro descartado · <button type="button" className="link-btn" onClick={undoDiscard}>Deshacer</button></p>
      )}
      {!started && success && (
        <p className="save-ok save-ok-anim" role="status" key={success}><svg className="save-ok-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg><span>{success}{savedLink && <> · <Link to={savedLink}>Ver</Link></>}</span></p>
      )}
      {askDirection ? (
        <div className="dir-ask">
          <h3 className="dir-ask-title">¿Entró o salió dinero?</h3>
          <div className="dir-ask-options">
            <button type="button" className="dir-opt in" onClick={() => setDest((d) => ({ ...d, kind: 'cobro', touched: true, chosen: true }))}>
              <span className="dir-opt-arrow" aria-hidden="true">↓</span>
              <span className="dir-opt-title">Entró</span>
              <span className="dir-opt-sub">Me pagaron</span>
            </button>
            <button type="button" className="dir-opt out" onClick={() => setDest((d) => ({ ...d, kind: 'pago', touched: true, chosen: true }))}>
              <span className="dir-opt-arrow" aria-hidden="true">↑</span>
              <span className="dir-opt-title">Salió</span>
              <span className="dir-opt-sub">Yo pagué</span>
            </button>
          </div>
        </div>
      ) : !started ? (
        <div className="capture-hero">
          <label htmlFor="file" className="capture-drop">
            <span className="capture-icon" aria-hidden="true">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.2-1.8A1.5 1.5 0 0 1 10.5 3.5h3a1.5 1.5 0 0 1 1.2.7L15.9 6h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" /><circle cx="12" cy="12.5" r="3.5" /></svg>
            </span>
            <span className="capture-title">Sube el comprobante</span>
            <span className="capture-sub">Cotejo lee el monto, la fecha y la referencia por ti.</span>
            <span className="btn btn-primary capture-btn">Tomar foto o elegir captura</span>
          </label>
          <button type="button" className="capture-manual" onClick={() => setManual(true)}>Registrar sin foto</button>
          {canChooseDest && (
            <button type="button" className="capture-manual dir-back" onClick={() => setDest((d) => ({ ...d, chosen: false }))}>
              {dest.kind === 'pago' ? '↑ Salida' : '↓ Entrada'} · Cambiar
            </button>
          )}
        </div>
      ) : (
      <div className="card" style={{ marginBottom: 32 }}>
        <form onSubmit={handleSubmit}>
          <div className={`capture-strip is-${aiStatus}`}>
            {previewUrl ? <span className="capture-thumb-wrap"><img src={previewUrl} alt="" className="capture-thumb" /></span> : (
              <span className="capture-thumb capture-thumb-empty" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" /></svg>
              </span>
            )}
            <div className="capture-strip-text">
              <span className="capture-strip-title">{!fileName ? 'Sin foto' : /\.pdf$/i.test(fileName) ? 'PDF del comprobante' : 'Foto del comprobante'}</span>
              <span className="capture-strip-status">
                {(aiStatus === 'uploading' || aiStatus === 'analyzing') && <Spinner />}
                {aiMessage || (fileName ? '' : 'Agrégala si la tienes.')}
              </span>
            </div>
            {busyEvidence
              ? <button type="button" className="capture-change" onClick={cancelEvidence}>Cancelar</button>
              : <label htmlFor="file" className="capture-change">{fileName ? 'Cambiar' : 'Agregar'}</label>}
          </div>

          <ReceiptAlerts result={check} />
          {isRepeat && (
            <button type="button" className="btn btn-rust discard-top" onClick={discardDraft} disabled={submitting}>
              Descartar comprobante
            </button>
          )}

          {readMode && (
            <div className="read-summary">
              <div className="read-summary-amount">{money(form.amount, form.currency)}</div>
              <dl className="read-summary-rows">
                {form.origin_account_holder && <><dt>De</dt><dd>{form.origin_account_holder}{form.origin_bank ? ` · ${form.origin_bank}` : ''}</dd></>}
                {!(canChooseDest && dest.kind === 'pago') && (selectedAccount || needsManualBank) && <><dt>Llegó a</dt><dd>{selectedAccount ? `${selectedAccount.bank} · ${selectedAccount.alias} (${selectedAccount.last4})` : (form.manual_bank || 'Otro banco')}</dd></>}
                {form.reference_raw && <><dt>Referencia</dt><dd>{form.reference_raw}</dd></>}
                {form.transaction_date && <><dt>Fecha</dt><dd>{parseLocalDate(form.transaction_date)?.toLocaleDateString('es-HN', { day: 'numeric', month: 'short', year: 'numeric' })}</dd></>}
              </dl>
              {dateWarning && <p className="read-summary-warn">⚠ {dateWarning}</p>}
              <button type="button" className="read-summary-edit" onClick={() => setEditing(true)}>Corregir datos</button>
            </div>
          )}

          {!readMode && <div className="field">
            <label htmlFor="amount">Monto</label>
            <input
              id="amount"
              type="number"
              step="0.01"
              min="0"
              value={form.amount}
              onChange={(e) => updateField('amount', e.target.value)}
              required
            />
          </div>}

          {canChooseDest && guessedKind && guessedKind !== dest.kind && (
            <div className="dir-hint" role="status">
              <span>{guessedKind === 'pago' ? 'El comprobante parece una salida: lo pagó tu empresa.' : 'El comprobante parece una entrada: llegó a tu cuenta.'}</span>
              <button type="button" className="capture-change" onClick={() => { setDest((d) => ({ ...d, kind: guessedKind, touched: true, chosen: true })); setGuessedKind(null) }}>
                Cambiar a {guessedKind === 'pago' ? 'salida' : 'entrada'}
              </button>
            </div>
          )}

          {canChooseDest && (
            <SaveDestination
              organizationId={membership.organization_id}
              value={dest}
              onChange={(v) => setDest({ ...v, touched: true })}
              payeeHint={form.destination_account_holder}
              payerHint={form.origin_account_holder}
            />
          )}

          {!readMode && !(canChooseDest && dest.kind === 'pago') && accounts.length === 1 && !needsManualBank && (
            <div className="field">
              <label>Llegó a</label>
              <div className="account-row">
                <span><strong>{accounts[0].bank}</strong> · {accounts[0].alias} ({accounts[0].last4})</span>
                <button type="button" className="capture-change" onClick={() => updateField('receiving_account_id', OTHER)}>Cambiar</button>
              </div>
            </div>
          )}

          {!(canChooseDest && dest.kind === 'pago') && accounts.length >= 2 && !(readMode && form.receiving_account_id) && (
            <div className="field">
              <label htmlFor="receiving_account_id">¿A cuál de tus cuentas cayó este pago?</label>
              <p style={{ fontSize: 12, opacity: 0.6, marginTop: -4, marginBottom: 6 }}>
                No es el banco del cliente: es tu cuenta, donde debió llegar el dinero.
              </p>
              <select
                id="receiving_account_id"
                value={form.receiving_account_id}
                onChange={(e) => updateField('receiving_account_id', e.target.value)}
              >
                <option value="">Selecciona una cuenta</option>
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.bank} · {acc.alias} ({acc.last4})
                  </option>
                ))}
                <option value={OTHER}>Otro banco / no estoy seguro</option>
              </select>
            </div>
          )}

          {!readMode && !(canChooseDest && dest.kind === 'pago') && needsManualBank && (
            <div className="field">
              <label htmlFor="manual_bank">Nombre del banco</label>
              <input
                id="manual_bank"
                type="text"
                list="bank-options"
                value={form.manual_bank}
                onChange={(e) => updateField('manual_bank', e.target.value)}
                placeholder="ej. Ficohsa"
              />
            </div>
          )}

          {!readMode && <>
          <div className="field">
            <label htmlFor="reference_raw">Referencia / N° comprobante (opcional)</label>
            <input
              id="reference_raw"
              type="text"
              value={form.reference_raw}
              onChange={(e) => updateField('reference_raw', e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="transaction_date">Fecha de la transacción (opcional)</label>
            <input
              id="transaction_date"
              type="date"
              value={form.transaction_date}
              onChange={(e) => { updateField('transaction_date', e.target.value); setDateWarning(null) }}
            />
            {dateWarning && (
              <p style={{ color: 'var(--amber)', fontSize: 13, marginTop: 4 }}>⚠ {dateWarning}</p>
            )}
          </div>

          <datalist id="bank-options">
            {bankOptions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>

          {showMore || hasExtraDetails ? (
            <div className="more-fields">
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div className="field" style={{ flex: '1 1 200px' }}>
                <label htmlFor="origin_account_holder">Cuenta origen · nombre (opcional)</label>
                <input
                  id="origin_account_holder"
                  type="text"
                  value={form.origin_account_holder}
                  onChange={(e) => updateField('origin_account_holder', e.target.value)}
                  placeholder="Quién envía"
                />
              </div>
              <div className="field" style={{ flex: '1 1 160px' }}>
                <label htmlFor="origin_account_number">Cuenta origen · número (opcional)</label>
                <input
                  id="origin_account_number"
                  type="text"
                  value={form.origin_account_number}
                  onChange={(e) => updateField('origin_account_number', e.target.value)}
                />
              </div>
              <div className="field" style={{ flex: '1 1 160px' }}>
                <label htmlFor="origin_bank">Banco origen (opcional)</label>
                <input
                  id="origin_bank"
                  type="text"
                  list="bank-options"
                  value={form.origin_bank}
                  onChange={(e) => updateField('origin_bank', e.target.value)}
                  placeholder="Banco de quien envía"
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="destination_account_holder">Cuenta destino · nombre/razón social (opcional)</label>
              <input
                id="destination_account_holder"
                type="text"
                value={form.destination_account_holder}
                onChange={(e) => updateField('destination_account_holder', e.target.value)}
                placeholder="A nombre de quién está la cuenta receptora"
              />
            </div>

            <div className="field">
              <label htmlFor="notes">Notas (opcional)</label>
              <textarea
                id="notes"
                rows={2}
                value={form.notes}
                onChange={(e) => updateField('notes', e.target.value)}
              />
            </div>
            </div>
          ) : (
            <button type="button" className="more-toggle" onClick={() => setShowMore(true)}>
              Más detalles (opcional)
              <span className="more-toggle-hint">Quién envía, banco, cuenta destino y notas</span>
            </button>
          )}
          </>}

          {!(canChooseDest && dest.kind === 'pago') && <div className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <input
              id="customer_waiting"
              type="checkbox"
              checked={form.customer_waiting}
              onChange={(e) => updateField('customer_waiting', e.target.checked)}
              style={{ width: 'auto' }}
            />
            <label htmlFor="customer_waiting" style={{ margin: 0 }}>El cliente está esperando confirmación</label>
          </div>}

          {error && <p className="error-text">{error}</p>}
          {success && <p style={{ color: 'var(--teal-text)', fontSize: 13, marginTop: 8 }}>{success}{savedLink && <> <Link to={savedLink}>Ver</Link></>}</p>}

          {isRepeat ? (
            <div className="discard-first">
              <button type="submit" className="btn btn-secondary" disabled={submitting || busyEvidence} style={{ width: '100%', minHeight: 46 }}>
                {submitting && <Spinner />}{submitting ? 'Guardando...' : 'Registrar de todos modos'}
              </button>
            </div>
          ) : (<>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting || aiStatus === 'uploading' || aiStatus === 'analyzing'}
            style={{ marginTop: 8, width: '100%', minHeight: 46 }}
          >
            {submitting && <Spinner />}{submitting ? 'Guardando...' : (canChooseDest && dest.kind === 'pago') ? 'Guardar salida' : 'Registrar entrada'}
          </button>
          <button type="button" className="capture-manual discard-link" onClick={discardDraft} disabled={submitting}>Cancelar registro</button>
          </>)}
        </form>
      </div>
      )}

      <h3 style={seesAll ? { marginBottom: 2 } : undefined}>{seesAll ? 'Últimos comprobantes' : 'Tus últimos registros'}</h3>
      {seesAll && <p className="recent-scope">De {membership.organizations?.name || 'esta cuenta'}: los que registra tu equipo y los que llegan por enlace.</p>}
      <RecentRecords organizationId={membership.organization_id} membershipId={membership.id} refreshKey={recentKey} everyone={seesAll} />
    </div>
  )
}
