import { HealthRepository } from '../repositories/health-repository'

export class HealthService {
  constructor(private health: HealthRepository) {}

  // Rejeita quando o banco não responde.
  checkDatabase() {
    return this.health.ping()
  }
}
