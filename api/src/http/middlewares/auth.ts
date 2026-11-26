import { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { env } from '../../config/env'
import { CurrentUser } from '../../domain/ticket'

// Requisição que já passou por requireAuth: o usuário do token fica em req.user.
type AuthenticatedRequest = Request & { user: CurrentUser }

// Claims que o próprio signToken grava. O papel não é revalidado aqui: as rotas
// decidem com o valor do token, como sempre foi (um papel desconhecido só não
// passa em nenhuma checagem de papel).
type TokenClaims = { sub: string; role: CurrentUser['role'] }

function isAuthenticated(req: Request): req is AuthenticatedRequest {
  return 'user' in req
}

export function signToken(user: { id: string; role: string }) {
  return jwt.sign({ sub: user.id, role: user.role }, env.jwtSecret, { expiresIn: '8h' })
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'unauthorized', message: 'Token ausente' })
  }
  try {
    const payload = jwt.verify(header.slice(7), env.jwtSecret) as TokenClaims
    const user: CurrentUser = { id: payload.sub, role: payload.role }
    Object.assign(req, { user })
    next()
  } catch {
    return res.status(401).json({ error: 'unauthorized', message: 'Token inválido' })
  }
}

// Usuário autenticado da requisição; só para rotas que vêm depois de requireAuth.
export function currentUser(req: Request): CurrentUser {
  if (!isAuthenticated(req)) throw new Error('rota autenticada sem requireAuth antes')
  return req.user
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = isAuthenticated(req) ? req.user : undefined
    if (!user || !roles.includes(user.role)) {
      return res.status(403).json({ error: 'forbidden', message: 'Sem permissão' })
    }
    next()
  }
}
