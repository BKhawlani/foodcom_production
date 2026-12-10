import type { ProfessionalField, ResumeStatus } from '../../domain/recruitment'
import type { MessageKey } from './index'

export const fieldLabels = {
  operations: 'operations', quality: 'quality', logistics: 'logistics', sales: 'sales',
  finance: 'finance', maintenance: 'maintenance', unspecified: 'fieldUnspecified', other: 'fieldOther',
} satisfies Record<ProfessionalField | 'unspecified' | 'other', MessageKey>

export const statusLabels = {
  pending: 'statusPending', processing: 'statusProcessing', completed: 'statusCompleted',
  retrying: 'statusRetrying', failed: 'statusFailed',
} satisfies Record<ResumeStatus, MessageKey>
