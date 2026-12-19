import { z } from 'zod'

export const originalDomains = ['bills', 'tasks', 'calendar']
export const peerDomains = [...originalDomains, 'knowledge']
export const domain = z.enum(peerDomains)
export const domains = z.array(domain).min(1).max(peerDomains.length).refine(rows => new Set(rows).size === rows.length)
export const deviceId = z.string().regex(/^[0-9a-f]{64}$/)
export const address = z.string().min(1).max(8192)
const invite = z.string().startsWith('alcor1.').max(16000)
const permissions = { domains, write: z.boolean() }
const offerId = z.string().regex(/^[a-f0-9]{32}$/)
export const scopeOffer = z.object({ id: offerId, owner: deviceId, member: deviceId, dataset: z.uuid(), ...permissions }).strict()
const grantDecision = z.object({ id: offerId, accept: z.boolean() }).strict()
const name = z.string().trim().min(1).max(80)
const action = (op, fields = {}) => z.object({ op: z.literal(op), ...fields }).strict()
export const peerControl = z.discriminatedUnion('op', [
  action('memoryScope',{id:deviceId,workspaceId:z.string().min(1).max(256).nullable()}),
  action('status'), action('pause'), action('start', {
    mode: z.enum(['network','iroh','relay']), host: z.string().min(1).max(128).optional(),
    port: z.number().int().min(1).max(65535).optional(), relay: z.string().max(512).optional(), publicRelay:z.boolean().optional(),
  }),
  action('invite', permissions), action('preview', { invite }), action('compare', {invite,...permissions}), action('join', { invite, plan:z.uuid(), name, ...permissions }),
  action('approve', { id: deviceId, ...permissions }), action('reject', { id: deviceId }),
  action('grant', { id: deviceId, ...permissions }), action('revoke', { id: deviceId }), action('address', { id:deviceId, address }), action('sync', { id: deviceId }),
  action('acceptGrant', { offer: offerId }), action('rejectGrant', { offer: offerId }),
  action('conflicts', { domain }), action('resolve', { domain, key:z.string().min(1).max(2048),
    heads:z.array(deviceId).min(2).max(256), choice:deviceId }),
])
// Replacing non-overlapping scopes suspends data access until the offer is accepted.
export const member = z.object({ id: deviceId, name, address, ...permissions,
  domains: z.union([domains, z.tuple([])]),
}).strict()
export const roster = z.object({ dataset:z.uuid(), owner:deviceId, version:z.number().int().positive(),
  members:z.array(member).min(1).max(64) }).strict()
export const signedRoster = z.object({ body:roster, sig:z.string().regex(/^[0-9a-f]{128}$/) }).strict()
export const invitation = z.object({ v:z.literal(1), dataset:z.uuid(), owner:deviceId, address,
  token:z.string().regex(/^[0-9a-f]{48}$/), expires:z.number().int(), ...permissions }).strict()
export const wireRequest = z.discriminatedUnion('op', [
  action('compare',{dataset:z.uuid(),token:invitation.shape.token,domain,offset:z.number().int().nonnegative(), rows:z.array(z.tuple([deviceId,deviceId])).max(1024),done:z.boolean()}),
  action('join', { dataset:z.uuid(), token:invitation.shape.token, plan:z.uuid(), name, address, ...permissions }),
  action('roster', { dataset:z.uuid(), roster:signedRoster, address:address.optional(), grantDecision:grantDecision.optional() }),
  action('wake', { dataset:z.uuid() }),
  action('memory',{dataset:z.uuid(),proof:deviceId}),
  action('pull', { dataset:z.uuid(), domain, after:z.number().int().nonnegative(), finance:z.literal(2).optional() }),
])
