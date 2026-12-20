import { z } from 'zod'

const service = z.enum(['email','school','model'])
const prompt = z.string().trim().min(1).max(4000)
const request = (action,fields={}) => z.object({ action:z.literal(action),service,...fields }).strict()
export const sharingRequests = [
  request('shareOptions'), request('shareStatus'), request('shareStop'),
  request('shareStart',{ option:z.uuid(), confirm:z.literal(true) }),
  request('shareConnect',{ code:z.string().regex(/^[A-Za-z0-9_-]{43}$/), confirm:z.literal(true) }),
  request('shareRun',{ prompt:prompt.optional() }),
]
export const sharingRequest = z.discriminatedUnion('action',sharingRequests)
export const query = service => z.object(service==='model'?{prompt}:{}).strict()
