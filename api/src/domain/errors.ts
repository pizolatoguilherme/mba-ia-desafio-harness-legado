// Erro de aplicação: carrega o status HTTP, o código e a mensagem que a API
// devolve. Fica fora de http/ para que services/ possam lançá-lo sem conhecer o
// Express; o errorHandler de http/errors.ts o traduz em resposta.
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
