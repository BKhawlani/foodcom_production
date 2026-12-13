import type { InquiryDetail, InquiryFolder, InquiryRow, inquiryHistoryActions } from '../../data/inquiries-api'
import type { MessageKey } from '../../shared/i18n'

export const categories = {
  quotation: 'inquiryQuotation', catering: 'inquiryCatering', partnership: 'inquiryPartnership',
  feedback: 'inquiryFeedback', general: 'inquiryGeneral',
} satisfies Record<InquiryRow['category'], MessageKey>

export const statuses = {
  new: 'inquiryNew', in_progress: 'inquiryInProgress', resolved: 'inquiryResolved', closed: 'inquiryClosed',
} satisfies Record<InquiryRow['status'], MessageKey>

export const folders = {
  inbox: 'inquiryInbox', archive: 'inquiryArchive', trash: 'inquiryTrash',
} satisfies Record<InquiryFolder, MessageKey>

export const languages = {
  ar: 'inquiryLangAr', en: 'inquiryLangEn', tr: 'inquiryLangTr', id: 'inquiryLangId',
} satisfies Record<InquiryDetail['language'], MessageKey>

export const historyActions = {
  'inquiries.received': 'inquiryHistoryReceived', 'inquiries.status_changed': 'inquiryHistoryStatus',
  'inquiries.assigned': 'inquiryHistoryAssignment', 'inquiries.note_added': 'inquiryHistoryNote',
  'inquiries.archived': 'inquiryHistoryArchived', 'inquiries.unarchived': 'inquiryHistoryUnarchived',
  'inquiries.deleted': 'inquiryHistoryTrashed', 'inquiries.restored': 'inquiryHistoryRestored',
  'inquiries.viewed': 'inquiryHistoryViewed', 'inquiries.read': 'inquiryHistoryRead', 'inquiries.unread': 'inquiryHistoryUnread',
} satisfies Record<(typeof inquiryHistoryActions)[number], MessageKey>
