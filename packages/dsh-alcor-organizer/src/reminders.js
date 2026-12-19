import { development, devPolicy } from './dev-policy.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
async function notify(title) {
  if (process.platform === 'darwin') {
    await execute('/usr/bin/osascript', ['-e', 'on run argv\ndisplay notification (item 1 of argv) with title "Alcor 事务提醒"\nend run', title], { timeout: 10000 })
  } else throw new Error('当前系统尚未配置桌面提醒适配器。')
}

export class ReminderDelivery {
  constructor(worker, { send = notify, diagnostic = () => {}, serialize, channels, checkApple } = {}) {
    this.worker = worker
    this.send = send
    this.diagnostic = diagnostic
    this.serialize = serialize
    this.channels = channels
    this.checkApple = checkApple
    this.closed = false
  }

  tick() {
    if (this.closed) return Promise.resolve()
    if (this.pending) return this.pending
    this.pending = Promise.all([
      this.deliver().catch(error => this.diagnostic('提醒投递失败：' + error.message)),
      this.deliverChannels().catch(() => this.diagnostic('消息提醒投递未能完成，请查看提醒状态。')),
    ]).finally(() => { this.pending = undefined })
    return this.pending
  }

  async deliver() {
    if (development && !devPolicy().notifications) return
    for (const reminder of await this.worker.call('due_reminders')) {
      if (this.closed) break
      let error
      try {
        if (development && !devPolicy().notifications) throw Error('Dev 通知已暂停。')
        await this.send((development ? '[DEV] ' : '') + reminder.title)
      }
      catch (failure) { error = failure.message }
      await this.worker.call('invoke', { domain: 'tasks', method: 'acknowledge_desktop_reminder', arguments: {
        delivery_id: reminder.delivery_id, claim_id: reminder.claim_id, shown: !error, ...(error ? { error } : {}),
      } })
      if (error) this.diagnostic('提醒尚未送达：' + error)
    }
  }

  async deliverChannels() {
    if (!this.channels || development && !devPolicy().sending) return
    for (const candidate of await this.worker.call('channel_reminders_due')) {
      if (this.closed) break
      const messages = this.channels()
      if (!messages?.sendOwnerReminder) continue
      const read = await this.worker.call('channel_reminder_candidate', candidate)
      if (!read) continue
      let apple
      // The Apple worker can call back into the organizer during sync; do not hold its queue here.
      try { apple = await this.checkApple(candidate.domain, read.native) }
      catch { continue }
      if (this.closed || !apple || this.channels() !== messages) continue
      await this.serialize(async () => {
        if (this.closed || this.channels() !== messages) return
        const reminder = await this.worker.call('channel_reminder_candidate', { ...candidate,
          verified: read.native, completed: apple.completed === true })
        if (!reminder) return
        let outcome = 'unknown'
        try {
          const text = `${candidate.domain === 'tasks' ? '事务提醒' : '日程提醒'}：${reminder.title}`.slice(0, 1000)
          const result = await messages.sendOwnerReminder(reminder.channel, reminder.target, text, reminder.id)
          if (['sent', 'rejected', 'offline'].includes(result?.delivery)) outcome = result.delivery
        } catch {
          this.diagnostic('消息提醒未确认送达，不会自动重发。')
        } finally {
          await this.worker.call('finish_channel_reminder', { ...candidate, outcome })
        }
      })
    }
  }

  async close() { this.closed = true; await this.pending }
}
