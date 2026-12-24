import { supabase } from './supabase'

// Las tablas de grupos no se leen directo desde la app (solo por funciones de
// la base), así que pedir guest_submissions con payment_groups(name) falla
// entera y en silencio. Aquí se buscan los nombres aparte, igual que la
// página Grupos: los grupos de la cuenta y, solo de los grupos que salen en
// la lista, quién es cada integrante.
export async function groupNames(organizationId, rows) {
  const groupIds = [...new Set((rows || []).map((r) => r.group_id).filter(Boolean))]
  if (!groupIds.length) return { group: {}, member: {} }
  const group = {}, member = {}
  const { data: groups } = await supabase.rpc('list_payment_groups', { p_organization_id: organizationId })
  ;(groups || []).forEach((g) => { group[g.group_id] = g.name })
  const needMembers = groupIds.filter((id) => (rows || []).some((r) => r.group_id === id && r.group_member_id))
  const lists = await Promise.all(needMembers.map((id) => supabase.rpc('list_payment_group_members', { p_group_id: id })))
  lists.forEach((res) => (res.data || []).forEach((m) => { member[m.member_id] = m.display_name }))
  return { group, member }
}
