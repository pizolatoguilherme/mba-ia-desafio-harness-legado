// Tipos de domínio do chamado no front. Repetem os valores de api/src/domain/ticket.ts,
// mas o front não importa nada de api/ (invariante G8): se a API mudar um valor, mude aqui também.
export type TicketStatus = 'open' | 'in_progress' | 'resolved'

export type TicketCategory = 'billing' | 'technical' | 'account' | 'other'

export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent'

export type TriageStatus = 'pending' | 'done' | 'failed'
