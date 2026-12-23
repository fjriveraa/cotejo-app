// Reglas para que un comprobante no mezcle datos (auditoría, fase 1):
//  · Cada borrador pertenece a UN destinatario (empresa + enlace + persona).
//  · Al cambiar la imagen, los datos leídos de la anterior se borran.
//  · Antes de enviar, el archivo debe ser de la misma empresa a la que se paga.

// Borrador separado por empresa, enlace y persona del enlace.
export function guestDraftKey({ orgId = null, linkCode = null, memberCode = null }) {
  return `guest:${orgId || 'sin-empresa'}:${linkCode || ''}:${memberCode || ''}`
}

// Campos que salen del comprobante. Al cambiar la imagen se vacían para que
// la nueva lectura los llene; los datos de contacto y la nota se conservan.
export const RECEIPT_FIELDS = ['amount', 'referenceRaw', 'transactionDate', 'originBank', 'originAccountHolder', 'originAccountNumber']

export function clearReceiptFields(form, { currency = 'HNL', nameFromReceipt = false } = {}) {
  const next = { ...form, currency }
  RECEIPT_FIELDS.forEach((k) => { next[k] = '' })
  if (nameFromReceipt) next.submitterName = ''
  return next
}

// El archivo se sube a `<empresa>/<id>.<ext>`: solo sirve para esa empresa.
export function evidenceBelongsTo(path, orgId) {
  if (!path) return true
  return Boolean(orgId) && String(path).startsWith(`${orgId}/`)
}
