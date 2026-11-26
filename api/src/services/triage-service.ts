import { classifyTicket } from '../integrations/ai-client'
import { TicketRepository } from '../repositories/ticket-repository'

const BATCH_SIZE = 10

export class TriageService {
  constructor(private tickets: TicketRepository) {}

  async runOnce() {
    const tickets = await this.tickets.listByTriageStatus('pending', BATCH_SIZE)

    for (const ticket of tickets) {
      try {
        const result = await classifyTicket(ticket)
        await this.tickets.update(ticket.id, { category: result.category, priority: result.priority, triageStatus: 'done' })
        console.log(`chamado ${ticket.id} triado: ${result.category}/${result.priority}`)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.log(`falha na triagem do chamado ${ticket.id}: ${message}`)
        await this.tickets.update(ticket.id, { triageStatus: 'failed' })
      }
    }
  }
}
