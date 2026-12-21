const destinations = new Set(['new','entry','budget','subscription','reimbursement','loan','refund','anomaly','summary'])
export function openFinance(link) {
  if (!link || !destinations.has(link.kind) || typeof link.id!=='string' || !link.id) return
  window.dispatchEvent(new CustomEvent('alcor:finance-open',{detail:{kind:link.kind,id:link.id}}))
}
