// Raiz de composição: o único lugar que liga repositories (Prisma) a services.
// A API (main.ts) entrega estes services ao app HTTP; o worker usa o de triagem.
import { env } from './config/env'
import { attachmentRepository } from './repositories/attachment-repository'
import { healthRepository } from './repositories/health-repository'
import { replyRepository } from './repositories/reply-repository'
import { statsRepository } from './repositories/stats-repository'
import { ticketRepository } from './repositories/ticket-repository'
import { userRepository } from './repositories/user-repository'
import { AttachmentService } from './services/attachment-service'
import { AuthService } from './services/auth-service'
import { HealthService } from './services/health-service'
import { StatsService } from './services/stats-service'
import { SuggestionService } from './services/suggestion-service'
import { TicketService } from './services/ticket-service'
import { TriageService } from './services/triage-service'

const tickets = new TicketService(ticketRepository, replyRepository)

export const services = {
  auth: new AuthService(userRepository),
  tickets,
  attachments: new AttachmentService(attachmentRepository, tickets, env.uploadDir),
  suggestions: new SuggestionService(tickets, userRepository),
  health: new HealthService(healthRepository),
  stats: new StatsService(statsRepository),
}

export const triageService = new TriageService(ticketRepository)
