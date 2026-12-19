export function focusedTaskRecords(records) {
  return records.flatMap(record => {
    if (!Object.hasOwn(record.business ?? {}, 'current_occurrence')) return [record]
    const occurrences = [record.business.current_occurrence, record.business.last_completed_occurrence].filter(Boolean)
    if (!occurrences.length) return [{ ...record, business: { ...record.business, occurrence_unavailable: true } }]
    return occurrences.map(occurrence => ({
      ...record, due: occurrence.due_on, status: occurrence.status === 'completed' ? 'done' : 'open',
      business: { ...record.business, due_time: Object.hasOwn(occurrence, 'due_time') ? occurrence.due_time : record.business.due_time,
        planned_on: occurrence.planned_on, apple_history: !!occurrence.apple_history, status: occurrence.status, occurrence_id: occurrence.id, completed_at: occurrence.completed_at },
    }))
  })
}

export function taskCompletion(record) {
  return { todo_id: record.business?.occurrence_id ?? record.id, completed: record.status !== 'done' }
}

export function appleTaskRecord(row) {
  return {
    id:row.id, kind:'task', title:row.title, details:row.notes, due:row.due_on,
    status:row.status === 'completed' ? 'done' : 'open', archived:false,
    createdAt:row.updated_at, updatedAt:row.updated_at, business:row,
  }
}

// A version change may only follow a successful write to the exact open item.
// Unrelated refreshes never rebind by title or transfer actions to the next occurrence.
export function refreshTaskDetails(details, records, writtenId = null) {
  const current = details?.record
  if (current?.kind !== 'task' || !current.business?.apple?.direct) return details
  if (writtenId && writtenId !== current.id) return details
  const record = writtenId ? records[0] : records.find(item => item.id === current.id)
  if (!record || (writtenId && record.business.repeat_frequency && record.business.repeat_frequency !== 'none')) return null
  return { ...details, record }
}
