import { useEffect, useRef, useState } from 'react'
import { groupImageUrl } from '../lib/groupImages'
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { isPlausibleTransactionDate, parseLocalDate, dateConcern } from '../lib/dateSanity'
import PublicPageHeader from '../components/PublicPageHeader'
import Spinner from '../components/Spinner'
import Loading from '../components/Loading'
import { dateLabel, todayKey } from '../lib/installments'
import { useStoredState, clearStored } from '../hooks/useDraft'
import { guestDraftKey, clearReceiptFields, evidenceBelongsTo } from '../lib/receiptDraft'
import { hnMonthKey } from '../lib/dates'
import { userMessage } from '../lib/friendlyErrors'
import LegalNote from '../components/LegalNote'

const emptyForm = {
  submitterName: '',
  submitterContact: '',
  amount: '',
  currency: 'HNL',
  referenceRaw: '',
  transactionDate: '',
  originBank: '',
  originAccountHolder: '',
  originAccountNumber: '',
  notes: ''
}

async function hashFile(file) {
  const buffer = await file.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Hash perceptual (dHash de 64 bits): a diferencia del hash exacto de
// arriba, este detecta imágenes visualmente muy parecidas aunque el
// archivo haya sido recortado, recomprimido o le hayan puesto un filtro —
// se calcula aquí mismo en el navegador, sin costo ni llamada a ningún
// servicio externo. Si algo falla (formato no soportado, etc.) se
// devuelve null y simplemente esa señal no aplica para este envío.
async function computePerceptualHash(file) {
  if (!file.type.startsWith('image/')) return null
  try {
    const bitmap = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    canvas.width = 9
    canvas.height = 8
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0, 9, 8)
    const { data } = ctx.getImageData(0, 0, 9, 8)
    const gray = []
    for (let i = 0; i < data.length; i += 4) {
      gray.push((data[i] + data[i + 1] + data[i + 2]) / 3)
    }
    let hash = 0n
    let bit = 0n
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const left = gray[y * 9 + x]
        const right = gray[y * 9 + x + 1]
        if (left > right) hash |= (1n << bit)
        bit += 1n
      }
    }
    const TWO63 = 1n << 63n
    const TWO64 = 1n << 64n
    const signed = hash >= TWO63 ? hash - TWO64 : hash
    return signed.toString()
  } catch (err) {
    console.error('No se pudo calcular el hash perceptual:', err)
    return null
  }
}

function monthKey(offset) {
  return hnMonthKey(offset)
}
function monthName(k) {
  const [y, m] = k.split('-').map(Number)
  const t = new Date(y, m - 1, 1).toLocaleDateString('es-HN', { month: 'long', year: 'numeric' })
  return t.charAt(0).toUpperCase() + t.slice(1)
}

export default function GuestSubmit() {
  // Un solo envío a la vez (ver el envío más abajo).
  const sendingRef = useRef(false)
  const navigate = useNavigate()
  const { organizationId, linkCode, memberCode } = useParams() // organizationId: enlace directo de empresa; linkCode: enlace de grupo
  const [searchParams] = useSearchParams()
  const isDirectLink = Boolean(organizationId)
  const isGroupLink = Boolean(linkCode)
  // El mismo enlace directo puede ser para el QR de la tienda (?presencial=1)
  // o para compartir por WhatsApp/Instagram (sin el parámetro) — son casos
  // distintos aunque apunten a la misma empresa.
  const isInPerson = isDirectLink && searchParams.get('presencial') === '1'

  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const [selectedOrg, setSelectedOrg] = useState(null)
  const [loadingDirectOrg, setLoadingDirectOrg] = useState(isDirectLink || isGroupLink)
  // Cuando el enlace ya identifica a la persona (uno individual del roster,
  // no el genérico del grupo), no tiene sentido pedirle su nombre otra vez
  // ni dejar que lo cambie -- ya sabemos quién es.
  const [groupInfo, setGroupInfo] = useState(null)
  const [payPeriod, setPayPeriod] = useState(null)
  const [linkStatus, setLinkStatus] = useState(null) // cuotas y si ya dejó su correo
  const [payerEmail, setPayerEmail] = useState('')
  const [unpaidPeriods, setUnpaidPeriods] = useState([])
  const [qtyCfg, setQtyCfg] = useState({ allow: false, label: '', max: 10, v2: false, linkAmount: null, linkName: '' })
  // Moneda del cobro (la del grupo; un subgrupo usa la de su principal).
  const [groupCur, setGroupCur] = useState('HNL')
  const sym = groupCur === 'USD' ? 'US$' : 'L'
  const [qty, setQty] = useState(1)
  const [groupImages, setGroupImages] = useState([])
  const [groupOptions, setGroupOptions] = useState([])
  const [payAccounts, setPayAccounts] = useState([])
  const [copiedAcc, setCopiedAcc] = useState(null)
  const [chosenOption, setChosenOption] = useState(null)
  const payOrgId = selectedOrg?.organization_id
  useEffect(() => {
    if (!payOrgId) return
    let cancelled = false
    supabase.rpc('public_payment_accounts', { p_organization_id: payOrgId }).then(({ data }) => {
      if (!cancelled) setPayAccounts(data || [])
    })
    return () => { cancelled = true }
  }, [payOrgId])
  const needsPick = groupOptions.length > 0 && !chosenOption
  const v2 = qtyCfg.v2
  const unitAmount = Number(groupInfo?.member_expected_amount || groupInfo?.default_expected_amount || (v2 ? qtyCfg.linkAmount : 0)) || 0
  const stepBadge = (n, inv) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22, borderRadius: 11, background: inv ? '#fff' : '#306950', color: inv ? '#306950' : '#fff', fontSize: 13, fontWeight: 700, marginRight: 8, letterSpacing: 0 }}>{n}</span>
  )
  // Lo escrito se guarda en el teléfono por si la persona cambia de app (por
  // ejemplo, para copiar la referencia del banco) y el sistema cierra la página.
  // Un borrador por destinatario: lo guardado para una empresa nunca aparece
  // al pagarle a otra.
  const draftKey = guestDraftKey({ orgId: selectedOrg?.organization_id || organizationId, linkCode, memberCode })
  const [form, setForm] = useStoredState(`${draftKey}:form`, emptyForm)
  const [file, setFile] = useState(null)
  const [previewUrl, setPreviewUrl] = useState(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) { setPreviewUrl(null); return }
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const [evidencePath, setEvidencePath] = useStoredState(`${draftKey}:path`, null)
  const [fileHash, setFileHash] = useStoredState(`${draftKey}:hash`, null)
  const [perceptualHash, setPerceptualHash] = useStoredState(`${draftKey}:phash`, null)
  const [aiStatus, setAiStatus] = useStoredState(`${draftKey}:ai`, 'idle') // idle | uploading | analyzing | done | error | skipped
  const [aiMessage, setAiMessage] = useState(null)
  useEffect(() => {
    // Si se cerró a mitad de subir/leer, se vuelve a empezar desde la foto.
    if (aiStatus === 'uploading' || aiStatus === 'analyzing') { setAiStatus('idle'); setEvidencePath(null) }
    else if (evidencePath && aiStatus !== 'idle') setAiMessage('Recuperamos lo que estabas llenando. Revísalo y envía.')
    // Lo recuperado se vuelve a revisar: los avisos no se guardan con el borrador.
    const c = dateConcern(form.transactionDate)
    if (c?.kind === 'old') setDateWarning(c)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // dateWarning: null | { kind: 'old', date, daysAgo } | { kind: 'unreadable', date }
  const [dateWarning, setDateWarning] = useState(null)
  const [oldDateConfirmed, setOldDateConfirmed] = useState(false)
  const [nameFromReceipt, setNameFromReceipt] = useState(false)
  // Cuando la IA lee el monto con buena confianza, no tiene sentido pedirle
  // al invitado que "llene" un formulario que ya está lleno -- se le muestra
  // un resumen para CONFIRMAR (revisar y enviar), no para completar. Si algo
  // no cuadra, puede pasar a edición manual con un solo click.
  const [extractionConfidence, setExtractionConfidence] = useState(null)
  const [manualOverride, setManualOverride] = useState(false)
  // Copia cruda de lo que la IA leyó del comprobante, guardada aparte de lo
  // que termina en el formulario -- así el negocio puede comparar en su cola
  // "lo que decía la imagen" contra "lo que el invitado terminó mandando",
  // sin importar si editó algo antes de enviar.
  const [rawExtraction, setRawExtraction] = useState(null)
  // Cada foto nueva invalida la lectura de la anterior que aún esté en curso.
  const fileSeq = useRef(0)
  // Si cambia el destinatario, cualquier foto o lectura en curso deja de valer.
  const prevDraftKey = useRef(draftKey)
  useEffect(() => {
    if (prevDraftKey.current === draftKey) return
    prevDraftKey.current = draftKey
    fileSeq.current += 1
    setFile(null)
    setRawExtraction(null)
    setDateWarning(null)
    setOldDateConfirmed(false)
    setNameFromReceipt(false)
    // Se cargó el borrador de este destinatario: se revisa otra vez.
    if (evidencePath && aiStatus !== 'idle' && aiStatus !== 'uploading' && aiStatus !== 'analyzing') setAiMessage('Recuperamos lo que estabas llenando. Revísalo y envía.')
    const c = dateConcern(form.transactionDate)
    if (c?.kind === 'old') setDateWarning(c)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!isDirectLink) return
    let cancelled = false
    supabase.rpc('public_get_organization_for_payment', { p_organization_id: organizationId }).then(({ data, error }) => {
      if (cancelled) return
      setLoadingDirectOrg(false)
      if (error || !data || data.length === 0) {
        setError('No encontramos a quien recibe este pago. Pídele el enlace correcto.')
      } else {
        setSelectedOrg(data[0])
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId])

  useEffect(() => {
    if (!isGroupLink) return
    let cancelled = false
    supabase.rpc('resolve_payment_group_link', { p_link_code: linkCode, p_member_code: memberCode || null }).then(({ data, error }) => {
      if (cancelled) return
      setLoadingDirectOrg(false)
      const row = data?.[0]
      if (error || !row) {
        setError('Este enlace no es válido. Pide uno nuevo a quien te lo compartió.')
        return
      }
      setSelectedOrg({ organization_id: row.organization_id, name: row.organization_name })
      setGroupInfo(row)
      if (row.period_type === 'monthly') {
        // Mes que se paga: se sugiere el más antiguo pendiente (si es su enlace personal).
        supabase.rpc('member_unpaid_periods', { p_link_code: linkCode, p_member_code: memberCode || null }).then(({ data: up }) => {
          if (cancelled) return
          const list = (up || []).map((r) => r.period)
          setUnpaidPeriods(list)
          setPayPeriod(list[0] || monthKey(0))
        })
      }
      supabase.rpc('payment_group_options', { p_link_code: linkCode }).then(({ data: opts }) => {
        if (!cancelled) setGroupOptions(opts || [])
      })
      supabase.rpc('payment_group_public_info', { p_link_code: linkCode }).then(({ data: info }) => {
        if (!cancelled) {
          setGroupImages(info?.[0]?.image_paths || [])
          const cur = info?.[0]?.currency === 'USD' ? 'USD' : 'HNL'
          setGroupCur(cur)
          setForm((prev) => (prev.amount ? prev : { ...prev, currency: cur }))
          setQtyCfg({ allow: Boolean(info?.[0]?.allow_quantity), label: info?.[0]?.quantity_label || '', max: info?.[0]?.quantity_max || 10, v2: Boolean(info?.[0]?.compact_layout), linkAmount: info?.[0]?.expected_amount ?? null, linkName: info?.[0]?.group_name || '' })
        }
      })
      if (row.member_id && memberCode) {
        supabase.rpc('member_link_status', { p_link_code: linkCode, p_member_code: memberCode }).then(({ data: st }) => {
          if (!cancelled && st?.[0]) setLinkStatus(st[0])
        })
      }
      if (row.member_id) {
        // Enlace individual: ya sabemos quién es -- se precarga el nombre y
        // no se le pide que lo escriba.
        setForm((prev) => ({ ...prev, submitterName: row.member_display_name }))
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkCode, memberCode])

  async function handleSearch(e) {
    e.preventDefault()
    if (query.trim().length < 3) { setError('Escribe al menos 3 letras del nombre de quien recibió el pago.'); return }
    setSearching(true)
    setSearched(true)
    setError(null)
    const { data, error } = await supabase.rpc('public_search_organizations_for_payment', { p_query: query.trim() })
    setSearching(false)
    if (error) setError(userMessage(error))
    else setResults(data || [])
  }

  function updateField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function resetEvidence() {
    setFile(null)
    setEvidencePath(null)
    setFileHash(null)
    setPerceptualHash(null)
    setAiStatus('idle')
    setAiMessage(null)
    setDateWarning(null)
    setOldDateConfirmed(false)
    setNameFromReceipt(false)
    setExtractionConfidence(null)
    setManualOverride(false)
    setRawExtraction(null)
  }

  function applyExtraction(data) {
    if (!data) return
    // Fecha dudosa: si es antigua (pero válida) se conserva y se le pregunta a
    // la persona si es correcta -- no se le pide "corregirla", porque un
    // comprobante viejo real no tiene nada que corregir. Si es imposible
    // (futura o ilegible) sí se descarta y se pide la fecha.
    if (data.transaction_date && !isPlausibleTransactionDate(data.transaction_date)) {
      const d = parseLocalDate(data.transaction_date)
      const today = new Date(); today.setHours(0, 0, 0, 0)
      const daysAgo = d ? Math.round((today.getTime() - d.getTime()) / 86400000) : null
      if (d && daysAgo > 0) {
        setDateWarning({ kind: 'old', date: data.transaction_date, daysAgo })
      } else {
        setDateWarning({ kind: 'unreadable', date: data.transaction_date })
        data = { ...data, transaction_date: null }
      }
    }
    setForm((prev) => {
      const next = { ...prev }
      if (data.amount && !prev.amount) next.amount = String(data.amount)
      if (data.currency && (data.currency === 'HNL' || data.currency === 'USD')) next.currency = data.currency
      if (data.reference_raw && !prev.referenceRaw) next.referenceRaw = data.reference_raw
      if (data.transaction_date && !prev.transactionDate) next.transactionDate = data.transaction_date
      if (data.origin_bank && !prev.originBank) next.originBank = data.origin_bank
      if (data.origin_account_holder && !prev.originAccountHolder) next.originAccountHolder = data.origin_account_holder
      if (data.origin_account_holder && !prev.submitterName && !groupInfo?.member_id) {
        next.submitterName = data.origin_account_holder.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase())
        setNameFromReceipt(true)
      }
      if (data.origin_account_number && !prev.originAccountNumber) next.originAccountNumber = data.origin_account_number
      return next
    })
  }

  // Cancela la subida o la lectura en curso; lo que llegue después se ignora.
  function cancelEvidence() {
    fileSeq.current += 1
    setForm((prev) => clearReceiptFields(prev, { currency: groupCur, nameFromReceipt }))
    resetEvidence()
  }

  async function handleFileChange(e) {
    const selected = e.target.files?.[0] ?? null
    // Permite volver a elegir la misma foto; si se cerró el selector sin
    // elegir (o el teléfono no pudo cargarla), se conserva lo que había.
    if (e.target) e.target.value = ''
    if (!selected) return
    const seq = ++fileSeq.current
    const stale = () => seq !== fileSeq.current
    // Si ya había un comprobante, sus datos leídos se borran: la nueva foto
    // vuelve a llenarlos (antes se enviaban el monto y la referencia viejos).
    const replacing = Boolean(file || evidencePath || rawExtraction)
    if (replacing) setForm((prev) => clearReceiptFields(prev, { currency: groupCur, nameFromReceipt }))
    resetEvidence()
    if (!selected || !selectedOrg) return
    setFile(selected)

    // La subida y la lectura con IA son dos pasos distintos que pueden
    // fallar por razones distintas -- antes un error de CUALQUIERA de los
    // dos mostraba el mismo mensaje ("no se pudo leer con IA... el archivo
    // ya quedó guardado"), lo cual era falso cuando en realidad la subida
    // había fallado (el archivo nunca se guardó). Separarlos evita decirle
    // al invitado que algo se guardó cuando no fue así.
    // Los hashes (para detectar comprobantes reciclados) son una mejora
    // aparte de la subida en sí -- algunos navegadores embebidos (Instagram,
    // WhatsApp en iOS) restringen crypto.subtle o createImageBitmap y antes
    // eso hacía fallar la subida COMPLETA con el mismo mensaje engañoso.
    // Ahora, si fallan, simplemente ese comprobante no queda protegido por
    // esa señal de duplicado, pero la subida real sigue adelante.
    let hash = null
    try {
      hash = await hashFile(selected)
    } catch (err) {
      console.error('No se pudo calcular el hash del archivo (se sigue sin esta protección):', err)
    }
    if (stale()) return
    setFileHash(hash)
    const phash = await computePerceptualHash(selected)
    if (stale()) return
    setPerceptualHash(phash)

    let path = null
    try {
      setAiStatus('uploading')
      setAiMessage('Subiendo comprobante...')
      const ext = selected.name.split('.').pop()
      path = `${selectedOrg.organization_id}/${crypto.randomUUID()}.${ext}`
      const { error: uploadError } = await supabase.storage.from('guest-evidence').upload(path, selected)
      if (uploadError) throw uploadError
      if (stale()) return
      setEvidencePath(path)
    } catch (err) {
      if (stale()) return
      console.error('Error subiendo comprobante:', err)
      setAiStatus('error')
      setAiMessage(`No se pudo subir tu foto. ${userMessage(err, 'Revisa tu conexión e intenta de nuevo, o prueba con otra foto.')}`)
      return
    }

    if (!selected.type.startsWith('image/')) {
      // PDFs u otros formatos: se suben pero no se leen automáticamente.
      // Se marca al terminar la subida (antes quedaba en "Subiendo...").
      setAiStatus('skipped')
      setAiMessage('Tu archivo quedó guardado. Este formato no se lee automáticamente: completa los datos abajo.')
      return
    }

    try {
      setAiStatus('analyzing')
      setAiMessage('Leyendo comprobante con IA...')
      const { data: fnData, error: fnError } = await supabase.functions.invoke('analyze-guest-evidence', {
        body: { path, organization_id: selectedOrg.organization_id }
      })

      if (stale()) return
      if (fnError) throw fnError
      if (fnData?.extraction?.document_kind === 'cotejo_screen') {
        // Captura de la pantalla de confirmación de Cotejo (suele pasar justo
        // después de enviar): no es un comprobante, no se registra nada.
        setEvidencePath(null)
        setRawExtraction(null)
        setAiStatus('wrong_doc')
        setAiMessage('Esa es la pantalla de Cotejo, no el comprobante del banco. Si ya enviaste tu pago, no necesitas hacer nada más. Si vas a enviar otro, sube la captura que te dio tu banco.')
        const input = document.getElementById('file')
        if (input) input.value = ''
      } else if (fnData?.extraction) {
        setExtractionConfidence(fnData.extraction.confidence || null)
        setRawExtraction({ ...fnData.extraction, _path: path })
        applyExtraction(fnData.extraction)
        setAiStatus('done')
        setAiMessage('✓ Detectamos casi todo. Confirma los datos abajo y listo.')
      } else if (fnData?.rate_limited) {
        setAiStatus('skipped')
        setAiMessage('Por ahora no podemos leer el comprobante automáticamente. Completa los datos a mano — tu comprobante ya quedó guardado y puedes enviarlo igual.')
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

    if (!form.amount || Number(form.amount) <= 0) {
      setError('Ingresa un monto válido.')
      return
    }

    // Todo debe ser de la misma operación: el archivo, de la empresa a la que
    // se paga; la lectura de la IA, de ese mismo archivo.
    if (processing) {
      setError('Espera a que terminemos de leer tu comprobante.')
      return
    }
    if (!evidenceBelongsTo(evidencePath, selectedOrg?.organization_id)) {
      fileSeq.current += 1
      setForm((prev) => clearReceiptFields(prev, { currency: groupCur, nameFromReceipt }))
      resetEvidence()
      setError('Ese comprobante era para otro destinatario. Vuelve a subir la foto.')
      return
    }
    const ai = rawExtraction && rawExtraction._path === evidencePath ? rawExtraction : null

    // La fecha se revisa con lo que dice el formulario ahora, no con lo que
    // se revisó al leer la foto: así un borrador recuperado pasa por lo mismo.
    const concern = dateConcern(form.transactionDate)
    if (concern?.kind === 'future') {
      setError('La fecha del comprobante no puede ser posterior a hoy. Revísala.')
      return
    }
    if (concern?.kind === 'old' && !(dateWarning?.kind === 'old' && dateWarning.date === form.transactionDate)) {
      setDateWarning(concern)
      setOldDateConfirmed(false)
      setError('Confirma si la fecha del comprobante es correcta.')
      return
    }
    if (dateWarning?.kind === 'old' && form.transactionDate === dateWarning.date && !oldDateConfirmed) {
      setError('Confirma si la fecha del comprobante es correcta.')
      return
    }

    const confirmedOldNote = dateWarning?.kind === 'old' && oldDateConfirmed && form.transactionDate === dateWarning.date
      ? `[Fecha antigua confirmada por quien envió: ${dateWarning.date}, hace ${dateWarning.daysAgo} días]`
      : null
    const finalNotes = [form.notes.trim(), confirmedOldNote].filter(Boolean).join('\n')

    setSubmitting(true)
    try {
      const { data, error: rpcError } = await supabase.rpc('submit_guest_payment', {
        p_organization_id: selectedOrg.organization_id,
        p_submitter_name: form.submitterName.trim() || null,
        p_submitter_contact: form.submitterContact.trim() || null,
        p_amount: Number(form.amount),
        p_currency: form.currency,
        p_reference_raw: form.referenceRaw.trim() || null,
        p_transaction_date: form.transactionDate || null,
        p_origin_bank: form.originBank.trim() || null,
        p_origin_account_holder: form.originAccountHolder.trim() || null,
        p_origin_account_number: form.originAccountNumber.trim() || null,
        p_notes: finalNotes || null,
        p_evidence_path: evidencePath,
        p_file_hash: fileHash,
        p_is_in_person: isInPerson,
        p_perceptual_hash: perceptualHash,
        p_detected_bank: ai?.bank || null,
        p_detected_account_last4: ai?.account_last4 || null,
        p_ai_amount: ai?.amount ?? null,
        p_ai_currency: ai?.currency || null,
        p_ai_reference_raw: ai?.reference_raw || null,
        p_ai_transaction_date: /^\d{4}-\d{2}-\d{2}$/.test(ai?.transaction_date || '') ? ai.transaction_date : null,
        p_ai_confidence: ai?.confidence || null,
        p_group_id: groupInfo?.group_id || null,
        p_group_member_id: groupInfo?.member_id || null,
        p_quantity: qtyCfg.allow ? qty : 1,
        p_group_period: groupInfo?.period_type === 'monthly' ? payPeriod : null
      })

      if (rpcError) throw rpcError

      // Correo para recordatorios (opcional). Si falla no frena el envío.
      const contactMail = /@/.test(form.submitterContact) ? form.submitterContact : ''
      const mail = (payerEmail.trim() || (linkStatus && !linkStatus.has_email ? contactMail.trim() : '')).toLowerCase()
      if (mail && memberCode && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) {
        try { await supabase.rpc('set_member_email_from_link', { p_link_code: linkCode, p_member_code: memberCode, p_email: mail }) } catch { /* opcional */ }
      }

      if (data?.duplicate) {
        clearStored(draftKey)
        if (data.tracking_token) navigate(`/comprobante/estado/${data.tracking_token}?ya_enviado=1`)
        else setError('Este comprobante ya se había enviado antes. Si crees que es un error, escríbele a quien te compartió el enlace.')
        return
      }

      clearStored(draftKey)
      navigate(`/comprobante/estado/${data.tracking_token}`)
    } catch (err) {
      setError(userMessage(err, 'No se pudo enviar tu comprobante.'))
    } finally {
      setSubmitting(false)
    }
  }

  const processing = aiStatus === 'uploading' || aiStatus === 'analyzing'
  // Paso 1: solo el selector. Paso 2: "leyendo". Paso 3: campos ya llenos.
  const showFields = aiStatus === 'done' || aiStatus === 'skipped' || (aiStatus === 'error' && Boolean(evidencePath))
  const inReviewMode = aiStatus === 'done' && Boolean(form.amount) && (extractionConfidence?.amount ?? 0) >= 0.6 && !manualOverride

  const dateNotice = !dateWarning ? null : dateWarning.kind === 'old' ? (
    <div style={{ background: 'rgba(176, 137, 0, 0.1)', borderRadius: 10, padding: 12, marginTop: 10, fontSize: 14 }}>
      <div>
        Este comprobante es del <strong>{parseLocalDate(dateWarning.date)?.toLocaleDateString('es-HN', { day: 'numeric', month: 'long', year: 'numeric' })}</strong>
        {' '}(hace {dateWarning.daysAgo >= 60 ? `${Math.round(dateWarning.daysAgo / 30)} meses` : `${dateWarning.daysAgo} días`}).
      </div>
      {oldDateConfirmed && form.transactionDate === dateWarning.date ? (
        <div style={{ marginTop: 6, color: 'var(--teal-text)' }}>✓ Fecha confirmada.</div>
      ) : (
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-primary" style={{ padding: '8px 12px', fontSize: 13 }} onClick={() => setOldDateConfirmed(true)}>Sí, es de esa fecha</button>
          <button type="button" className="btn" style={{ padding: '8px 12px', fontSize: 13 }} onClick={() => { setManualOverride(true); setDateWarning(null) }}>La fecha está mal</button>
        </div>
      )}
    </div>
  ) : (
    <p style={{ color: 'var(--amber)', fontSize: 13, marginTop: 8 }}>⚠ No pudimos leer bien la fecha del comprobante. Escríbela abajo.</p>
  )

  if (loadingDirectOrg) {
    return (
      <div className="login-wrap">
        <div className="card login-card" style={{ maxWidth: 480 }}>
          <PublicPageHeader />
          <Loading label="Cargando" />
        </div>
      </div>
    )
  }

  return (
    <div className="login-wrap" style={v2 ? { display: 'block', minHeight: 0, padding: `12px 12px ${selectedOrg && !needsPick && !showFields ? 170 : 24}px` } : undefined}>
      <div className="card login-card" style={v2 ? { maxWidth: 480, margin: '0 auto' } : { maxWidth: 480 }}>
        <PublicPageHeader compact={v2} />
        <h1 style={v2 ? { fontSize: 26, margin: '4px 0 2px', textAlign: 'center' } : undefined}>{v2 ? 'Enviar comprobante' : 'Enviar comprobante de pago'}</h1>
        {v2 && selectedOrg && <p style={{ textAlign: 'center', fontSize: 14, color: 'var(--muted, #6B7A72)', margin: '0 0 18px' }}>Pago a <strong style={{ color: '#173D2E' }}>{selectedOrg.name}</strong></p>}
        {!isDirectLink && !isGroupLink && <p>Busca a quien le hiciste la transferencia para que confirme tu pago.</p>}

        {!selectedOrg ? (
          <>
            <form onSubmit={handleSearch}>
              <div className="field">
                <label htmlFor="query">Nombre de quien recibió el pago</label>
                <input
                  id="query"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="ej. FARO HN"
                  required
                />
              </div>
              {error && <p className="error-text">{error}</p>}
              <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={searching}>
                {searching ? 'Buscando...' : 'Buscar'}
              </button>
            </form>

            {searched && !searching && (
              results.length === 0 ? (
                <p className="empty-state" style={{ marginTop: 16 }}>No encontramos a nadie con ese nombre.</p>
              ) : (
                <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {results.map((org) => (
                    <button
                      key={org.organization_id}
                      type="button"
                      className="btn btn-secondary"
                      style={{ textAlign: 'left' }}
                      onClick={() => setSelectedOrg(org)}
                    >
                      {org.name}
                      {org.verification_status === 'verified' && (
                        <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--teal-text)' }}>✓ Verificada</span>
                      )}
                    </button>
                  ))}
                </div>
              )
            )}
          </>
        ) : (
          <>
            {!v2 && <p style={{ fontSize: 14 }}>
              Enviando comprobante a <strong>{selectedOrg.name}</strong>
              {groupInfo?.group_name ? <> · <strong>{groupInfo.group_name}</strong></> : null}.{' '}
              {!isDirectLink && !isGroupLink && (
                <button type="button" onClick={() => setSelectedOrg(null)} style={{ background: 'none', border: 'none', color: 'var(--teal-text)', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontSize: 14 }}>
                  Cambiar
                </button>
              )}
            </p>}
            {groupInfo?.member_id && (
              <p style={{ fontSize: 13, opacity: 0.75, marginTop: -8 }}>
                Enviando como <strong>{groupInfo.member_display_name}</strong>.
              </p>
            )}
            {groupInfo?.period_type === 'installments' && linkStatus?.installments > 0 && (
              linkStatus.paid_count >= linkStatus.installments ? (
                <div className="inst-banner done">Ya completaste tus {linkStatus.installments} pagos ✓</div>
              ) : (
                <div className="inst-banner">
                  <div><strong>Estás pagando la cuota {linkStatus.paid_count + 1} de {linkStatus.installments}</strong></div>
                  <div className="inst-banner-sub">
                    {sym} {Number(linkStatus.installment_amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                    {linkStatus.next_due ? ` · ${linkStatus.next_due < todayKey() ? 'venció' : 'vence'} el ${dateLabel(linkStatus.next_due)}` : ''}
                  </div>
                  <div className="inst-bars" style={{ gridTemplateColumns: `repeat(${linkStatus.installments}, minmax(0, 1fr))` }} aria-hidden="true">
                    {Array.from({ length: linkStatus.installments }, (_, i) => <span key={i} className={`inst-bar ${i < linkStatus.paid_count ? 'paid' : i === linkStatus.paid_count ? 'late' : 'todo'}`} />)}
                  </div>
                </div>
              )
            )}
            {v2 && (
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: groupImages.length ? 'flex-start' : 'center', textAlign: groupImages.length ? 'left' : 'center', margin: '0 0 14px' }}>
                {groupImages.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                    {groupImages.slice(0, 2).map((p, i) => (
                      <a key={p} href={groupImageUrl(p)} target="_blank" rel="noreferrer" aria-label="Ampliar imagen" style={{ flex: 'none' }}>
                        <img src={groupImageUrl(p)} alt={`Referencia ${i + 1}`} style={{ width: 'min(150px, 38vw)', height: 'min(150px, 38vw)', objectFit: 'cover', borderRadius: 14, display: 'block', border: '1px solid rgba(0,0,0,0.10)', background: '#fff' }} />
                      </a>
                    ))}
                  </div>
                )}
                <div style={{ minWidth: 0, lineHeight: 1.3, flex: groupImages.length ? 1 : 'none' }}>
                  {groupInfo?.group_name && <div style={{ fontWeight: 600, fontSize: 17, color: '#173D2E' }}>{groupInfo.group_name}</div>}
                  <div style={{ fontSize: 13, opacity: 0.7 }}>{qtyCfg.linkName && qtyCfg.linkName !== groupInfo?.group_name ? qtyCfg.linkName : ''}{groupImages.length > 0 ? `${qtyCfg.linkName && qtyCfg.linkName !== groupInfo?.group_name ? ' · ' : ''}toca la imagen para ampliarla` : ''}</div>
                  {groupOptions.length > 0 && !needsPick && (
                    <button type="button" onClick={() => setChosenOption(null)} style={{ marginTop: 6, background: 'none', border: 'none', color: 'var(--teal-text)', fontWeight: 600, fontSize: 14, padding: '8px 0', minHeight: 44, cursor: 'pointer', textDecoration: 'underline' }}>← Cambiar grupo</button>
                  )}
                </div>
              </div>
            )}
            {groupInfo?.period_type === 'monthly' && payPeriod && (
              <div className="field pay-period">
                <label htmlFor="payPeriod">Mes que pagas</label>
                <select id="payPeriod" value={payPeriod} onChange={(e) => setPayPeriod(e.target.value)}>
                  {Array.from(new Set([...unpaidPeriods, monthKey(-1), monthKey(0), monthKey(1), monthKey(2)])).sort().map((k) => (
                    <option key={k} value={k}>{monthName(k)}{unpaidPeriods.includes(k) && k < monthKey(0) ? ' · pendiente' : ''}</option>
                  ))}
                </select>
                {unpaidPeriods.filter((k) => k < monthKey(0)).length > 0 && (
                  <small className="field-hint">Tienes {unpaidPeriods.filter((k) => k < monthKey(0)).length === 1 ? 'un mes anterior pendiente' : `${unpaidPeriods.filter((k) => k < monthKey(0)).length} meses anteriores pendientes`}.</small>
                )}
              </div>
            )}
            {groupImages.length > 0 && !v2 && (
              <div style={{ display: 'flex', gap: 8, overflowX: 'auto', margin: '0 0 14px', WebkitOverflowScrolling: 'touch' }}>
                {groupImages.map((p, i) => (
                  <a key={p} href={groupImageUrl(p)} target="_blank" rel="noreferrer" style={{ flex: 'none', width: groupImages.length === 1 ? '100%' : '78%' }}>
                    <img src={groupImageUrl(p)} alt={`Referencia ${i + 1}`} style={{ width: '100%', maxHeight: 260, objectFit: 'cover', borderRadius: 12, display: 'block' }} />
                  </a>
                ))}
              </div>
            )}
            {!needsPick && qtyCfg.allow && (
              <div style={{ margin: '2px 0 10px', padding: '10px 16px', borderRadius: 14, border: '1px solid var(--border)', background: 'var(--card)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ fontSize: 15, fontWeight: 600 }}>{qtyCfg.label ? `Cantidad de ${qtyCfg.label}` : 'Cantidad'}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button type="button" aria-label="Menos" onClick={() => setQty((q) => Math.max(1, q - 1))} disabled={qty <= 1} style={{ width: 44, height: 44, borderRadius: 12, border: '1px solid var(--teal)', background: 'var(--card)', color: 'var(--teal-text)', fontSize: 24, fontWeight: 700, cursor: 'pointer', opacity: qty <= 1 ? 0.35 : 1 }}>−</button>
                  <span style={{ minWidth: 40, textAlign: 'center', fontSize: 24, fontWeight: 700, fontFamily: 'var(--font-display, Montserrat, sans-serif)' }}>{qty}</span>
                  <button type="button" aria-label="Más" onClick={() => setQty((q) => Math.min(qtyCfg.max, q + 1))} disabled={qty >= qtyCfg.max} style={{ width: 44, height: 44, borderRadius: 12, border: '1px solid var(--teal)', background: 'var(--teal)', color: '#fff', fontSize: 24, fontWeight: 700, cursor: 'pointer', opacity: qty >= qtyCfg.max ? 0.35 : 1 }}>+</button>
                </div>
              </div>
            )}
            {!needsPick && unitAmount > 0 && !v2 && (
              <div style={{ margin: '4px 0 18px', padding: '14px 16px', borderRadius: 14, background: 'rgba(43,100,89,0.10)', border: '1px solid rgba(43,100,89,0.25)', textAlign: 'center' }}>
                <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--teal-text)' }}>Monto a pagar</div>
                <div style={{ fontFamily: 'var(--font-display, Montserrat, sans-serif)', fontSize: 38, fontWeight: 700, lineHeight: 1.15, color: '#173D2E' }}>
                  {sym} {(unitAmount * (qtyCfg.allow ? qty : 1)).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                </div>
                {qtyCfg.allow && qty > 1 && (
                  <div style={{ fontSize: 14, opacity: 0.75, marginTop: 2 }}>
                    {qty} × {sym} {unitAmount.toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                  </div>
                )}
              </div>
            )}
            {v2 && !needsPick && payAccounts.length === 0 && unitAmount > 0 && (
              <div style={{ margin: '0 0 12px', padding: '16px 14px', borderRadius: 14, border: '1px solid var(--border)', background: 'var(--card)', textAlign: 'center' }}>
                <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--teal-text)', marginBottom: 6 }}>Monto a pagar</div>
                <div style={{ fontFamily: 'var(--font-display, Montserrat, sans-serif)', fontSize: 32, fontWeight: 700, lineHeight: 1.05, color: '#173D2E' }}>
                  {sym} {(unitAmount * (qtyCfg.allow ? qty : 1)).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                </div>
                <div style={{ fontSize: 13, color: 'var(--muted, #6B7A72)', marginTop: 8 }}>Deposita a la cuenta que te indicó {selectedOrg.name}.</div>
              </div>
            )}
            {!needsPick && payAccounts.length > 0 && (
              <div style={{ margin: v2 ? '0 0 12px' : '0 0 18px', padding: v2 ? '12px 14px 14px' : '14px 16px', borderRadius: 14, border: '1px solid var(--border)', background: 'var(--card)', textAlign: v2 ? 'center' : 'left' }}>
                {v2 && unitAmount > 0 && (
                  <div style={{ margin: '0 0 6px' }}>
                    <div style={{ fontFamily: 'var(--font-display, Montserrat, sans-serif)', fontSize: 32, fontWeight: 700, lineHeight: 1.05, color: '#173D2E' }}>
                      {sym} {(unitAmount * (qtyCfg.allow ? qty : 1)).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                    </div>
                    {qtyCfg.allow && qty > 1 && <div style={{ fontSize: 14, opacity: 0.75, marginTop: 4 }}>{qty} × {sym} {unitAmount.toLocaleString('es-HN', { minimumFractionDigits: 2 })}</div>}
                  </div>
                )}
                <div style={{ display: v2 ? 'flex' : 'block', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 13, fontWeight: 600, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--teal-text)', marginBottom: v2 ? 8 : 8, paddingBottom: v2 ? 8 : 0, borderBottom: v2 ? '1px solid rgba(0,0,0,0.08)' : 'none' }}>
                  {v2 && stepBadge(1)}{v2 ? 'Deposita aquí' : 'Dónde pagar'}
                </div>
                <div style={{ display: 'grid', gap: 14 }}>
                  {payAccounts.map((a, i) => (
                    <div key={`${a.bank}-${a.account_number}-${i}`}>
                      <div style={{ fontWeight: 700, fontSize: v2 ? 15 : 16 }}>{a.bank}{a.account_type ? ` · ${a.account_type}` : ''}{a.currency && a.currency !== 'HNL' ? ` · ${a.currency}` : ''}</div>
                      {v2 && <div style={{ fontSize: 13, opacity: 0.8, fontWeight: 600, marginTop: 1 }}>{a.holder_name && !v2 ? 'A nombre de' : 'Encargado'}: {a.holder_name || selectedOrg.name}</div>}
                      <div style={{ display: 'flex', flexDirection: v2 ? 'column' : 'row', alignItems: 'center', justifyContent: v2 ? 'center' : 'flex-start', gap: v2 ? 6 : 10, flexWrap: 'wrap', margin: v2 ? '6px 0 0' : '2px 0' }}>
                        <span className={v2 ? `acc-num${copiedAcc === i ? ' copied' : ''}` : undefined} style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: v2 ? 21 : 20, fontWeight: 600, letterSpacing: '.04em', padding: v2 ? '0 8px' : 0 }}>{a.account_number}</span>
                        <button
                          type="button"
                          className={`btn btn-secondary${v2 ? ' copy-btn' : ''}${v2 && copiedAcc === i ? ' copied' : ''}`}
                          style={v2 ? { fontSize: 14, padding: '8px 16px', minHeight: 44, width: '100%', maxWidth: 220 } : { fontSize: 12, padding: '3px 10px' }}
                          onClick={() => { navigator.clipboard?.writeText(String(a.account_number).replace(/\s/g, '')); setCopiedAcc(i); setTimeout(() => setCopiedAcc(null), 2000) }}
                        >{copiedAcc === i ? (v2 ? '✓ Copiado' : 'Copiado') : (v2 ? 'Copiar número' : 'Copiar')}</button>
                      </div>
                      {(a.holder_name && !v2) && <div style={{ fontSize: 14, opacity: v2 ? 0.8 : 0.75, fontWeight: v2 ? 600 : 400 }}>{a.holder_name && !v2 ? 'A nombre de' : 'Encargado'}: {a.holder_name || selectedOrg.name}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {needsPick ? (
              <div style={{ margin: '4px 0 18px' }}>
                <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase', color: 'var(--teal-text)', marginBottom: 10 }}>Elige tu grupo</div>
                <div style={{ display: 'grid', gap: 10 }}>
                  {groupOptions.map((o) => (
                    <button
                      key={o.group_id}
                      type="button"
                      onClick={() => { setChosenOption(o.group_id); setGroupInfo((prev) => ({ ...prev, group_id: o.group_id, group_name: o.label, default_expected_amount: o.expected_amount, member_expected_amount: null })) }}
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, textAlign: 'left', padding: '16px 18px', borderRadius: 14, border: '2px solid var(--teal)', background: 'var(--card)', cursor: 'pointer', fontFamily: 'inherit' }}
                    >
                      <span style={{ fontWeight: 700, fontSize: 18, color: '#173D2E' }}>{o.label}</span>
                      {o.expected_amount ? (
                        <span style={{ fontFamily: 'var(--font-display, Montserrat, sans-serif)', fontWeight: 700, fontSize: 24, color: '#173D2E', whiteSpace: 'nowrap' }}>
                          {sym} {Number(o.expected_amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : (<>
            {groupOptions.length > 0 && !v2 && (
              <p style={{ fontSize: 13, margin: '0 0 8px' }}>
                <button type="button" onClick={() => setChosenOption(null)} style={v2 ? { background: 'none', border: '1px solid rgba(43,100,89,0.35)', borderRadius: 10, color: 'var(--teal-text)', cursor: 'pointer', padding: '10px 14px', minHeight: 44, fontSize: 14, fontWeight: 600 } : { background: 'none', border: 'none', color: 'var(--teal-text)', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontSize: 13 }}>← Cambiar grupo</button>
              </p>
            )}
            <form onSubmit={handleSubmit}>
              <div className="field">
                {!processing && !showFields && !v2 && (
                  <label
                    htmlFor="file"
                    style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '28px 16px', border: '2px dashed var(--teal)', borderRadius: 14, background: 'rgba(43, 100, 89, 0.06)', cursor: 'pointer', textAlign: 'center', fontWeight: 600, color: 'var(--teal-text)' }}
                  >
                    <span className="capture-icon" aria-hidden="true"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.2-1.8A1.5 1.5 0 0 1 10.5 3.5h3a1.5 1.5 0 0 1 1.2.7L15.9 6h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" /><circle cx="12" cy="12.5" r="3.5" /></svg></span>
                    <span style={{ fontSize: 16 }}>{v2 && stepBadge(2)}{v2 ? 'Sube tu comprobante de pago' : 'Subir o tomar foto del comprobante'}</span>
                    <span style={{ fontSize: 13, fontWeight: 400, opacity: 0.75 }}>Nosotros leemos los datos por ti</span>
                  </label>
                )}
                <input
                  id="file"
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={handleFileChange}
                  style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden', pointerEvents: 'none' }}
                  tabIndex={-1}
                />
                {processing && (
                  <div style={{ textAlign: 'center', padding: '32px 16px', borderRadius: 14, background: 'rgba(43, 100, 89, 0.06)' }}>
                    <Spinner />
                    <p style={{ margin: '10px 0 0', fontWeight: 600 }}>
                      {aiStatus === 'uploading' ? 'Subiendo tu comprobante...' : 'Leyendo tu comprobante...'}
                    </p>
                    <p style={{ margin: '4px 0 0', fontSize: 13, opacity: 0.65 }}>Solo toma unos segundos.</p>
                    <button type="button" onClick={cancelEvidence} style={{ marginTop: 12, background: 'none', border: 'none', color: 'var(--teal-text)', fontWeight: 600, fontSize: 14, padding: '10px 16px', minHeight: 44, cursor: 'pointer', textDecoration: 'underline' }}>
                      Cancelar y elegir otra foto
                    </button>
                  </div>
                )}
                {aiMessage && !processing && (
                  <p style={{ fontSize: 13, marginTop: 8, color: aiStatus === 'error' || aiStatus === 'wrong_doc' ? '#A63A36' : aiStatus === 'done' ? '#306950' : 'inherit' }}>
                    {aiMessage}
                  </p>
                )}
                {showFields && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
                    {previewUrl ? (
                      <button type="button" onClick={() => setPreviewOpen(true)} style={{ padding: 0, border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', background: 'none', cursor: 'pointer', width: 64, height: 64, flex: '0 0 auto' }} aria-label="Ver comprobante">
                        <img src={previewUrl} alt="Tu comprobante" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                      </button>
                    ) : (
                      <span style={{ fontSize: 13 }}>{file?.name}</span>
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                      {previewUrl && (
                        <button type="button" onClick={() => setPreviewOpen(true)} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', color: 'var(--teal-text)', textDecoration: 'underline', cursor: 'pointer', fontSize: 13 }}>
                          Ver mi comprobante
                        </button>
                      )}
                      <label htmlFor="file" style={{ textDecoration: 'underline', opacity: 0.75, cursor: 'pointer', fontWeight: 400, fontSize: 13 }}>
                        Cambiar foto
                      </label>
                    </div>
                  </div>
                )}
                {previewOpen && previewUrl && (
                  <div onClick={() => setPreviewOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.88)', zIndex: 1000, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
                    <img src={previewUrl} alt="Tu comprobante" style={{ maxWidth: '100%', maxHeight: '85%', objectFit: 'contain', borderRadius: 8 }} />
                    <button type="button" className="btn btn-primary" style={{ marginTop: 16 }} onClick={() => setPreviewOpen(false)}>Cerrar</button>
                  </div>
                )}
              </div>
              {showFields && (<>
              {inReviewMode ? (
                <div className="field" style={{ background: 'rgba(43, 100, 89, 0.06)', borderRadius: 10, padding: 14, marginBottom: 4 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Esto es lo que detectamos:</div>
                  <div style={{ fontSize: 14, marginBottom: 4 }}>
                    <strong>{form.currency} {Number(form.amount).toLocaleString('es-HN', { minimumFractionDigits: 2 })}</strong>
                  </div>
                  <div style={{ fontSize: 13, opacity: 0.75, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {form.referenceRaw && <span>Referencia: {form.referenceRaw}</span>}
                    {form.transactionDate && <span>Fecha: {form.transactionDate}</span>}
                    {(rawExtraction?.bank || rawExtraction?.account_last4) && (
                      <span>
                        Cuenta destino: {rawExtraction?.bank || 'banco no identificado'}
                        {rawExtraction?.account_last4 ? ` ****${rawExtraction.account_last4}` : ''}
                      </span>
                    )}
                    {form.originBank && <span>Banco origen: {form.originBank}</span>}
                    {form.originAccountHolder && <span>Titular origen: {form.originAccountHolder}</span>}
                    {form.originAccountNumber && <span>Cuenta origen: {form.originAccountNumber}</span>}
                  </div>
                  <p style={{ fontSize: 12, opacity: 0.55, marginTop: 8, marginBottom: 0 }}>
                    Comparamos estos datos con el comprobante y con las cuentas registradas de {selectedOrg.name}.
                  </p>
                  {dateNotice}
                  <button
                    type="button"
                    onClick={() => setManualOverride(true)}
                    style={{ background: 'none', border: 'none', padding: 0, marginTop: 10, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', fontSize: 13, opacity: 0.75 }}
                  >
                    Algo no está bien: editar a mano
                  </button>
                </div>
              ) : (
                <>
                  <div className="field">
                    <label htmlFor="amount">Monto</label>
                    <input id="amount" type="number" step="0.01" min="0" value={form.amount} onChange={(e) => updateField('amount', e.target.value)} required />
                  </div>
                  <div className="field">
                    <label htmlFor="currency">Moneda</label>
                    <select id="currency" value={form.currency} onChange={(e) => updateField('currency', e.target.value)}>
                      <option value="HNL">Lempiras (HNL)</option>
                      <option value="USD">Dólares (USD)</option>
                    </select>
                    {form.currency !== groupCur && (
                      <small className="field-hint">Este cobro es en {groupCur === 'USD' ? 'dólares' : 'lempiras'}. Un pago en otra moneda se guarda aparte y no se suma.</small>
                    )}
                  </div>
                  <div className="field">
                    <label htmlFor="referenceRaw">Referencia / N° de comprobante (opcional)</label>
                    <input id="referenceRaw" type="text" value={form.referenceRaw} onChange={(e) => updateField('referenceRaw', e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor="transactionDate">Fecha de la transferencia (opcional)</label>
                    <input
                      id="transactionDate"
                      type="date"
                      value={form.transactionDate}
                      onChange={(e) => { updateField('transactionDate', e.target.value); setDateWarning(null); setOldDateConfirmed(false) }}
                    />
                    {dateNotice}
                  </div>
                </>
              )}
              {!groupInfo?.member_id && (
                <div className="field">
                  <label htmlFor="submitterName">Nombre de quien envía</label>
                  <input id="submitterName" type="text" value={form.submitterName} onChange={(e) => { updateField('submitterName', e.target.value); setNameFromReceipt(false) }} required={isGroupLink} />
                  {nameFromReceipt && (
                    <p style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>Lo tomamos del comprobante (titular de la cuenta). Si pagó otra persona por ti, como un familiar, escribe aquí tu nombre como aparece en la lista.</p>
                  )}
                  {isGroupLink && !nameFromReceipt && (
                    <p style={{ fontSize: 12, opacity: 0.6, marginTop: 4 }}>Escribe tu nombre igual que en la lista para que te encontremos más rápido.</p>
                  )}
                </div>
              )}
              <div className="field">
                <label htmlFor="submitterContact">Tu teléfono o correo (para que te contacten si hace falta)</label>
                <input id="submitterContact" type="text" value={form.submitterContact} onChange={(e) => updateField('submitterContact', e.target.value)} />
              </div>
              {linkStatus && !linkStatus.has_email && (
                <div className="field">
                  <label htmlFor="payerEmail">Correo para avisos (opcional)</label>
                  <input id="payerEmail" type="email" inputMode="email" autoComplete="email" value={payerEmail} onChange={(e) => setPayerEmail(e.target.value)} maxLength={160} placeholder="ej. nombre@gmail.com" />
                  <small className="field-hint">Te avisamos cuando se acerque tu próximo pago. Puedes darte de baja cuando quieras.</small>
                </div>
              )}
              <div className="field">
                <label htmlFor="notes">Notas (opcional)</label>
                <textarea id="notes" rows={2} value={form.notes} onChange={(e) => updateField('notes', e.target.value)} />
              </div>
              {error && <p className="error-text">{error}</p>}
              <div style={{ position: 'sticky', bottom: 0, background: 'var(--card)', padding: '12px 0 calc(12px + env(safe-area-inset-bottom))', marginTop: 8, zIndex: 5 }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{ width: '100%' }}
                  disabled={submitting || processing}
                >
                  {submitting && <Spinner />}{submitting ? 'Enviando...' : inReviewMode ? 'Confirmar y enviar' : 'Enviar comprobante'}
                </button>
                <LegalNote action="enviar" style={{ marginTop: 8 }} />
              </div>
              </>)}
            </form>
            </>)}
          </>
        )}
        {v2 && selectedOrg && !needsPick && !processing && !showFields && (
          <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 20, padding: '10px 16px calc(10px + env(safe-area-inset-bottom))', background: 'rgba(246,247,245,0.96)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', borderTop: '1px solid rgba(0,0,0,0.08)' }}>
            {unitAmount > 0 && (
              <div style={{ textAlign: 'center', fontSize: 13, opacity: 0.75, margin: '0 auto 6px', maxWidth: 520 }}>
                Primero deposita <strong>{sym} {(unitAmount * (qtyCfg.allow ? qty : 1)).toLocaleString('es-HN', { minimumFractionDigits: 2 })}</strong> a la cuenta
              </div>
            )}
            <div style={{ maxWidth: 520, margin: '0 auto' }}>
              <label htmlFor="file" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, width: '100%', minHeight: 52, fontSize: 16, fontWeight: 600, cursor: 'pointer', boxSizing: 'border-box', background: 'var(--teal-strong)', color: '#fff', borderRadius: 14 }}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4" /><path d="M7 9l5-5 5 5" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 20, height: 20, borderRadius: 10, background: 'rgba(255,255,255,0.18)', color: '#fff', fontSize: 12, fontWeight: 600 }}>2</span>
                Ya deposité · Subir comprobante
              </label>
              <LegalNote action="enviar tu comprobante" style={{ marginTop: 6, fontSize: 11 }} />
            </div>
          </div>
        )}

        {!isDirectLink && !isGroupLink && (
          <p style={{ marginTop: 16, fontSize: 13, opacity: 0.7 }}>
            ¿Trabajas en una empresa registrada en Cotejo? <Link to="/login">Inicia sesión aquí</Link>
          </p>
        )}
      </div>
    </div>
  )
}
