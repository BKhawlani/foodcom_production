import type { AIProvider } from '../domain/recruitment'

export const syntheticProviders = {
  gemini: { name: 'Gemini', model: 'gemini-flash-demo' },
  nvidia: { name: 'NVIDIA', model: 'nemotron-demo' },
} as const satisfies Record<AIProvider, { name: string; model: string }>
