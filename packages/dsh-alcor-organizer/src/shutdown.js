// DSH 0.3 restricts ctx.root access. Only lifecycle state is needed here.
// Cordis exposes each fiber's parent context, including a self-parented root.
function hostRunning(ctx) {
  let fiber = ctx.fiber
  while (fiber?.parent?.fiber && fiber.parent.fiber !== fiber) fiber = fiber.parent.fiber
  return fiber?.runtime === null && fiber.state === 2
}

export async function closeOrganizer({ ctx, domain, businessWorker, knowledgeWorker }) {
  try {
    // Pausing on a full host shutdown would also turn off tomorrow's schedules.
    if (hostRunning(ctx)) {
      for (const [id] of domain.table('schedules').entries()) {
        try { await ctx.schedule.edit({ id, action: 'update', patch: { active: false } }) }
        catch { ctx.logger.warn('Alcor 自动化暂停失败，请在 DSH 自动化页面核对。') }
      }
    }
  } finally {
    try { await domain.close() }
    finally {
      try { await businessWorker.close() }
      finally { await knowledgeWorker?.close() }
    }
  }
}
