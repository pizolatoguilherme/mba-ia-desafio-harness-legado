import { z } from 'zod'
import { AppError } from '../domain/errors'
import { CurrentUser, Ticket, TicketDetails, TICKET_STATUSES, TicketStatus } from '../domain/ticket'
import { TicketRepository } from '../repositories/ticket-repository'
import { ReplyRepository } from '../repositories/reply-repository'
import { notifyAssignee } from './notification-service'

const PAGE_SIZE = 20

const createTicketSchema = z.object({
  title: z.string().trim().min(3, 'Título deve ter entre 3 e 120 caracteres').max(120, 'Título deve ter entre 3 e 120 caracteres'),
  description: z
    .string()
    .trim()
    .min(10, 'Descrição deve ter entre 10 e 5000 caracteres')
    .max(5000, 'Descrição deve ter entre 10 e 5000 caracteres'),
})

const replySchema = z.object({
  body: z.string().trim().min(1, 'A resposta não pode ser vazia').max(5000, 'A resposta pode ter no máximo 5000 caracteres'),
})

export class TicketService {
  constructor(
    private tickets: TicketRepository,
    private replies: ReplyRepository,
  ) {}

  async create(user: CurrentUser, input: unknown) {
    if (user.role !== 'customer') {
      throw new AppError(403, 'forbidden', 'Só clientes podem abrir chamados')
    }
    const parsed = createTicketSchema.safeParse(input)
    if (!parsed.success) {
      throw new AppError(422, 'validation_error', parsed.error.issues[0].message)
    }
    return this.tickets.create({ ...parsed.data, customerId: user.id })
  }

  // query vem crua da URL (pode ser string, array ou objeto): as checagens abaixo
  // são as de sempre, inclusive o parseInt sobre o valor convertido para texto.
  async list(user: CurrentUser, query: { status?: unknown; page?: unknown }) {
    let status: TicketStatus | undefined
    if (query.status) {
      if (!TICKET_STATUSES.includes(query.status as TicketStatus)) {
        throw new AppError(422, 'validation_error', 'Status inválido')
      }
      status = query.status as TicketStatus
    }
    const page = Math.max(1, parseInt(String(query.page || '1'), 10) || 1)
    const filter = user.role === 'customer' ? { customerId: user.id, status } : { status }
    const { items, total } = await this.tickets.list(filter, page, PAGE_SIZE)
    return { items, page, pageSize: PAGE_SIZE, total }
  }

  async getById(user: CurrentUser, id: string): Promise<Ticket> {
    const ticket = await this.tickets.findById(id)
    if (!ticket || (user.role === 'customer' && ticket.customerId !== user.id)) {
      throw new AppError(404, 'not_found', 'Chamado não encontrado')
    }
    return ticket
  }

  async getDetails(user: CurrentUser, id: string): Promise<TicketDetails> {
    await this.getById(user, id)
    const details = await this.tickets.findByIdWithDetails(id)
    // Só acontece se o chamado sumir entre as duas leituras: vira 500, como antes.
    if (!details) throw new Error(`chamado ${id} não encontrado ao montar o detalhe`)
    return details
  }

  async assign(user: CurrentUser, id: string) {
    if (user.role === 'customer') {
      throw new AppError(403, 'forbidden', 'Só atendentes e admins assumem chamados')
    }
    const ticket = await this.getById(user, id)
    if (ticket.status === 'resolved') {
      throw new AppError(409, 'invalid_transition', 'Chamado resolvido não pode ser assumido')
    }
    const updated = await this.tickets.update(id, { status: 'in_progress', assigneeId: user.id })
    notifyAssignee(updated, user.id)
    return updated
  }

  async resolve(user: CurrentUser, id: string) {
    if (user.role === 'customer') {
      throw new AppError(403, 'forbidden', 'Só atendentes e admins resolvem chamados')
    }
    const ticket = await this.getById(user, id)
    if (user.role !== 'admin' && ticket.assigneeId !== user.id) {
      throw new AppError(403, 'forbidden', 'Só quem assumiu o chamado pode resolver')
    }
    if (ticket.status !== 'in_progress') {
      throw new AppError(409, 'invalid_transition', 'Só chamado em andamento pode ser resolvido')
    }
    return this.tickets.update(id, { status: 'resolved' })
  }

  async addReply(user: CurrentUser, id: string, input: unknown) {
    const ticket = await this.getById(user, id)
    const parsed = replySchema.safeParse(input)
    if (!parsed.success) {
      throw new AppError(422, 'validation_error', parsed.error.issues[0].message)
    }
    const reply = await this.replies.create({ ticketId: id, authorId: user.id, body: parsed.data.body })
    if (user.role === 'customer' && ticket.status === 'resolved') {
      await this.tickets.update(id, { status: 'open' })
    }
    return reply
  }
}
