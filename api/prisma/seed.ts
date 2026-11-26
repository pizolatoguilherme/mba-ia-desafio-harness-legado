import { Prisma, PrismaClient, Role } from '@prisma/client'
import bcrypt from 'bcryptjs'

// Seed idempotente: pode rodar quantas vezes for preciso no mesmo banco.
// Usuários: upsert por e-mail; num usuário que já existe só se corrige o que
// impede a conta de entrar como documentado (senha e papel). Chamados de
// exemplo: criados só se ainda não existe um com o mesmo título e cliente.

const prisma = new PrismaClient()

type SeedUser = { name: string; email: string; password: string; role: Role }

async function ensureUser(seed: SeedUser) {
  const existing = await prisma.user.findUnique({ where: { email: seed.email } })
  const update: Prisma.UserUpdateInput = {}
  if (existing) {
    if (!(await bcrypt.compare(seed.password, existing.passwordHash))) {
      update.passwordHash = await bcrypt.hash(seed.password, 10)
    }
    if (existing.role !== seed.role) update.role = seed.role
  }
  return prisma.user.upsert({
    where: { email: seed.email },
    update,
    create: {
      name: seed.name,
      email: seed.email,
      passwordHash: await bcrypt.hash(seed.password, 10),
      role: seed.role,
    },
  })
}

async function ensureTicket(data: Prisma.TicketUncheckedCreateInput) {
  const existing = await prisma.ticket.findFirst({ where: { title: data.title, customerId: data.customerId } })
  if (existing) return existing
  return prisma.ticket.create({ data })
}

async function main() {
  const admin = await ensureUser({ name: 'Admin', email: 'admin@balcao.dev', password: 'Admin@123', role: 'admin' })
  const agent = await ensureUser({ name: 'Ana Atendente', email: 'agente@balcao.dev', password: 'Agente@123', role: 'agent' })
  const customer = await ensureUser({ name: 'Carlos Cliente', email: 'cliente@balcao.dev', password: 'Cliente@123', role: 'customer' })

  await ensureTicket({
    title: 'Não consigo emitir a segunda via do boleto',
    description: 'Quando clico em segunda via aparece uma tela em branco. Preciso pagar até sexta.',
    customerId: customer.id,
  })

  await ensureTicket({
    title: 'Erro ao salvar o perfil',
    description: 'Ao alterar o telefone no perfil aparece a mensagem "erro inesperado".',
    status: 'in_progress',
    category: 'technical',
    priority: 'medium',
    triageStatus: 'done',
    customerId: customer.id,
    assigneeId: agent.id,
    replies: {
      create: [{ authorId: agent.id, body: 'Oi, Carlos! Já estamos olhando o problema.' }],
    },
  })

  await ensureTicket({
    title: 'Dúvida sobre troca de senha',
    description: 'Qual o tamanho mínimo de senha que o sistema aceita?',
    status: 'resolved',
    category: 'account',
    priority: 'low',
    triageStatus: 'done',
    customerId: customer.id,
    assigneeId: agent.id,
    replies: {
      create: [
        { authorId: agent.id, body: 'A senha precisa ter pelo menos 8 caracteres.' },
        { authorId: customer.id, body: 'Obrigado!' },
      ],
    },
  })

  console.log(`seed ok: ${admin.email}, ${agent.email}, ${customer.email}`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
