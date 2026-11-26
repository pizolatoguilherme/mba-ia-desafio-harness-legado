import { TicketCategory, TicketPriority, TicketStatus } from '../domain/ticket'
import { prisma } from './prisma'

type Count<K> = { key: K; count: number }

export interface StatsRepository {
  countByStatus(): Promise<Count<TicketStatus>[]>
  countByCategory(): Promise<Count<TicketCategory | null>[]>
  countByPriority(): Promise<Count<TicketPriority | null>[]>
}

class PrismaStatsRepository implements StatsRepository {
  async countByStatus() {
    const rows = await prisma.ticket.groupBy({ by: ['status'], _count: { _all: true } })
    return rows.map((row) => ({ key: row.status, count: row._count._all }))
  }

  async countByCategory() {
    const rows = await prisma.ticket.groupBy({ by: ['category'], _count: { _all: true } })
    return rows.map((row) => ({ key: row.category, count: row._count._all }))
  }

  async countByPriority() {
    const rows = await prisma.ticket.groupBy({ by: ['priority'], _count: { _all: true } })
    return rows.map((row) => ({ key: row.priority, count: row._count._all }))
  }
}

export const statsRepository = new PrismaStatsRepository()
