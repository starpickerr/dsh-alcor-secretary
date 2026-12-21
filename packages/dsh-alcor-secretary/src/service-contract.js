import { z } from 'zod'

const service = z.enum(['email','school','model','bills','briefing'])
const prompt = z.string().trim().min(1).max(4000)
const line = size=>z.string().trim().min(1).max(size).regex(/^[^\r\n\0]+$/)
const ref = z.uuid(), revision=z.number().int().positive()
const schoolId=z.string().regex(/^[1-9]\d{0,18}$/)
const assignment={course:schoolId,assignment:schoolId}
const operations = {
  send:z.strictObject({op:z.literal('send'),to:z.email().max(320),subject:line(300),body:z.string().trim().min(1).max(12000)}),
  assignment:z.strictObject({op:z.literal('assignment'),...assignment}),
  submit:z.strictObject({op:z.literal('submit'),...assignment,attempt:z.number().int().nonnegative()}),
  bill:z.strictObject({op:z.literal('bill'),ref:ref.optional(),revision:revision.optional(),title:line(160),
    direction:z.enum(['expense','income']),amount:z.string().regex(/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/).refine(v=>Number(v)>0),date:z.iso.date()})
    .refine(v=>!!v.ref===!!v.revision),
  archive:z.strictObject({op:z.literal('archive'),ref,revision,archived:z.boolean()}),
  generate:z.strictObject({op:z.literal('generate'),notes:z.string().max(1500)}),
}
const permitted={email:['send'],school:['assignment','submit'],bills:['bill','archive'],briefing:['generate','archive']}
export const writing=command=>!!command && command.op!=='assignment'
const request = (action,fields={}) => z.strictObject({action:z.literal(action),service,...fields})
export const sharingRequests = [
  request('shareOptions'), request('shareStatus'), request('shareStop'),
  request('shareStart',{ option:z.uuid(), confirm:z.literal(true),write:z.boolean().optional(),session:z.boolean().optional() }),
  request('shareConnect',{ code:z.string().regex(/^[A-Za-z0-9_-]{43}$/), confirm:z.literal(true) }),
  request('shareRun',{ id:z.uuid().optional(),prompt:prompt.optional(),command:z.union(Object.values(operations)).optional() }),
  request('shareDecide',{ticket:z.uuid(),allow:z.boolean()}),
]
export const sharingRequest = z.discriminatedUnion('action',sharingRequests)
export const query = service => service==='model'?z.strictObject({prompt}):
  z.strictObject({command:z.union(permitted[service].map(op=>operations[op])).optional()})
