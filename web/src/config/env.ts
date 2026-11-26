// Único lugar do front que lê import.meta.env (invariante G5).
export const API_URL: string = import.meta.env.VITE_API_URL || 'http://localhost:4000'
