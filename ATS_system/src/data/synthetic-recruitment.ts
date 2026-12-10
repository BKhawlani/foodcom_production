import type { CandidateRecord, DashboardSnapshot } from './dashboard-repository'
import type { AIProvider, AIQueueTask, Education, ExtractedResume, ProfessionalField, ResumeId, ResumeStatus } from '../domain/recruitment'
import { resumeDetails } from './synthetic-resume-details'
import { syntheticProviders } from './synthetic-ai-config'

type ApplicantSeed = {
  name: string
  language: 'ar' | 'en'
  city: string | null
  title: string | null
  years?: number
  education?: Education[]
  skills?: string[]
  field: ProfessionalField | null
  applications: Array<readonly [daysAgo: number, status: ResumeStatus, field?: ProfessionalField | null]>
}

const applicants: readonly ApplicantSeed[] = [
  { name: 'سلمى الحارثي', language: 'ar', city: 'عدن', title: 'أخصائية ضمان الجودة', field: 'quality',
    years: 6, education: [{ qualification: 'دبلوم', level: 'diploma', specialization: 'الكيمياء', institution: null, completionYear: 2014 }, { qualification: 'بكالوريوس', level: 'bachelor', specialization: 'علوم الأغذية', institution: null, completionYear: 2018 }], skills: ['HACCP', 'التدقيق الداخلي'],
    applications: [[0, 'completed'], [21, 'completed'], [65, 'failed'], [116, 'completed']] },
  { name: 'Nadia Karim', language: 'en', city: 'Aden', title: 'Production Supervisor', field: 'operations',
    years: 11, education: [{ qualification: 'Bachelor’s degree', level: 'bachelor', specialization: 'Industrial Engineering', institution: null, completionYear: 2014 }], skills: ['Lean manufacturing', 'Production planning'],
    applications: [[1, 'completed'], [9, 'completed'], [38, 'completed']] },
  { name: 'عمر السقاف', language: 'ar', city: 'تعز', title: 'منسق الخدمات اللوجستية', field: 'logistics',
    years: 4, skills: ['إدارة المخزون'],
    applications: [[1, 'pending'], [12, 'completed'], [52, 'completed']] },
  { name: 'Maya Hassan', language: 'en', city: 'Taiz', title: 'Food Safety Specialist', field: 'quality',
    years: 8, education: [{ qualification: 'Master’s degree', level: 'master', specialization: 'Food Science', institution: null, completionYear: 2016 }], skills: ['HACCP', 'Food safety audits'],
    applications: [[2, 'completed'], [17, 'completed'], [91, 'completed']] },
  { name: 'فارس باوزير', language: 'ar', city: 'المكلا', title: 'مشرف صيانة', field: 'maintenance',
    applications: [[2, 'processing'], [23, 'completed'], [73, 'completed']] },
  { name: 'Leen Mansour', language: 'en', city: 'Aden', title: 'Account Executive', field: 'sales',
    applications: [[3, 'retrying'], [14, 'completed'], [44, 'completed']] },
  { name: 'ليلى الوادعي', language: 'ar', city: 'صنعاء', title: 'محاسبة تكاليف', field: 'finance',
    applications: [[5, 'failed'], [16, 'completed'], [94, 'completed']] },
  { name: 'Samir Nasser', language: 'en', city: null, title: 'Warehouse Lead', field: 'logistics',
    years: 10, education: [{ qualification: 'Diploma', level: 'diploma', specialization: 'Supply Chain Management', institution: null, completionYear: 2015 }], skills: ['Inventory management'],
    applications: [[5, 'completed'], [13, 'completed'], [69, 'completed']] },
  { name: 'مريم عبدالله', language: 'ar', city: 'عدن', title: null, field: null,
    applications: [[6, 'pending'], [15, 'completed', 'operations']] },
  { name: 'Yousef Aziz', language: 'en', city: 'Aden', title: 'Inventory Analyst', field: 'operations',
    years: 2, education: [{ qualification: 'Bachelor’s degree', level: 'bachelor', specialization: 'Business Administration', institution: null, completionYear: 2022 }], skills: ['Excel', 'Inventory management'],
    applications: [[8, 'completed'], [26, 'failed'], [58, 'completed']] },
  { name: 'آية المجاهد', language: 'ar', city: null, title: 'فنية مختبر أغذية', field: 'quality',
    years: 3, education: [{ qualification: 'بكالوريوس', level: 'bachelor', specialization: 'علوم الأغذية', institution: null, completionYear: 2021 }], skills: ['HACCP', 'التحاليل المخبرية'],
    applications: [[8, 'completed'], [19, 'completed'], [32, 'completed']] },
  { name: 'Hana Salem', language: 'en', city: 'Taiz', title: 'Shift Coordinator', field: 'operations',
    years: 5, education: [{ qualification: 'Diploma', level: 'diploma', specialization: 'Production Management', institution: null, completionYear: 2019 }], skills: ['Production planning'],
    applications: [[10, 'completed'], [16, 'completed'], [27, 'completed'], [86, 'completed']] },
  { name: 'رامي الخطيب', language: 'ar', city: 'عدن', title: 'مشرف تشغيل', field: 'operations',
    years: 12, education: [{ qualification: 'بكالوريوس', level: 'bachelor', specialization: 'الهندسة الصناعية', institution: null, completionYear: 2011 }], skills: ['تخطيط الإنتاج'],
    applications: [[11, 'completed'], [22, 'completed'], [47, 'completed']] },
  { name: 'Rana Ali', language: 'en', city: 'Aden', title: null, field: null,
    applications: [[15, 'completed'], [28, 'completed'], [123, 'completed']] },
  { name: 'هناء العريقي', language: 'ar', city: 'تعز', title: 'منسقة مبيعات', field: 'sales',
    years: 4, skills: ['إدارة الحسابات'],
    applications: [[17, 'completed'], [25, 'completed'], [68, 'completed']] },
  { name: 'Tariq Saeed', language: 'en', city: 'Aden', title: 'Fleet Coordinator', field: 'logistics',
    years: 7, education: [{ qualification: 'Diploma', level: 'diploma', specialization: 'Supply Chain Management', institution: null, completionYear: 2016 }], skills: ['Fleet scheduling'],
    applications: [[20, 'completed'], [29, 'completed'], [82, 'completed']] },
  { name: 'بشرى النهدي', language: 'ar', city: 'المكلا', title: 'أخصائية ضبط الجودة', field: 'quality',
    years: 5, education: [{ qualification: 'بكالوريوس', level: 'bachelor', specialization: 'علوم الأغذية', institution: null, completionYear: 2020 }], skills: ['HACCP'],
    applications: [[41, 'completed'], [119, 'completed']] },
  { name: 'Dalia Omar', language: 'en', city: 'Aden', title: 'Demand Planner', field: 'operations',
    applications: [[75, 'completed'], [126, 'completed']] },
]

const minute = 60_000
const day = 24 * 60 * minute

export interface SyntheticResumeDocument {
  id: ResumeId
  name: string
  language: 'ar' | 'en'
  version: number
  content: ExtractedResume
}

export function createSyntheticSnapshot(reference = new Date(), collectDocument?: (document: SyntheticResumeDocument) => void): DashboardSnapshot {
  const asOf = reference.toISOString()
  const tasks: AIQueueTask[] = []
  const candidates = applicants.map<CandidateRecord>((seed, index) => {
    const id = `candidate-${index + 1}` as const
    return {
      candidate: {
        id,
        language: seed.language,
        submitted: {
          name: seed.name, city: seed.city, email: `applicant-${index + 1}@example.test`,
          phone: index % 3 === 0 ? `+1 202-555-01${String(index + 1).padStart(2, '0')}` : null,
          country: seed.city ? (seed.language === 'ar' ? 'اليمن' : 'Yemen') : null,
          nationality: index % 4 === 0 ? (seed.language === 'ar' ? 'يمني' : 'Yemeni') : null,
        },
      },
      applications: seed.applications.map(([daysAgo, status, field], sequence) => {
        const suffix = `${index + 1}-${sequence + 1}`
        const resumeId = `resume-${suffix}` as const
        const submitted = reference.getTime() - daysAgo * day - (20 + index * 4) * minute
        const at = (offset: number) => new Date(submitted + offset * minute).toISOString()
        const completed = status === 'completed'
        const attempted = status !== 'pending'
        const error = status === 'failed' || status === 'retrying'
        const provider: AIProvider | null = attempted ? (index % 5 === 4 ? 'nvidia' : 'gemini') : null
        const detail = resumeDetails[id]
        const historical = sequence > 0
        const oldTitle = id === 'candidate-1' ? 'مراقبة جودة' : id === 'candidate-2' ? 'Production Coordinator' : seed.title
        const content: ExtractedResume = {
          currentTitle: historical ? oldTitle : seed.title,
          yearsOfExperience: historical && id === 'candidate-1' ? 5 : historical && id === 'candidate-2' ? 9 : seed.years ?? null,
          summary: historical && (id === 'candidate-1' || id === 'candidate-2') ? null : detail?.summary ?? null,
          experience: historical && detail?.experience && detail.experience.length > 1 ? detail.experience.slice(1) : detail?.experience ?? null,
          education: seed.education ?? null, skills: seed.skills?.map((name) => ({ name })) ?? null,
          certifications: detail?.certifications ?? null, languages: detail?.languages ?? null,
        }
        if (resumeId !== 'resume-18-1') collectDocument?.({ id: resumeId, name: seed.name, version: seed.applications.length - sequence,
          language: seed.language, content })
        tasks.push({
          id: `task-${suffix}`, resumeId, status, provider, model: provider ? syntheticProviders[provider].model : null,
          attempts: attempted ? (error || provider === 'nvidia' ? 2 : 1) : 0,
          lastErrorCode: error ? 'PROVIDER_TIMEOUT' : null,
          queuedAt: at(3), startedAt: attempted ? at(5) : null,
          finishedAt: completed || error ? at(12) : null,
          retryAt: status === 'retrying' ? new Date(reference.getTime() + 15 * minute).toISOString() : null,
        })
        return {
          application: {
            id: `application-${suffix}`, candidateId: id, resumeId,
            preferredField: field === undefined ? seed.field : field, submittedAt: at(0),
            status: daysAgo > 45 ? 'closed' : completed ? 'underReview' : 'received',
          },
          resume: {
            id: resumeId, fileName: `${resumeId}.pdf`, language: seed.language, status, provider,
            analyzedAt: completed ? at(12) : null,
            extracted: completed ? content : null,
          },
        }
      }),
    }
  })
  return { asOf, candidates, tasks }
}
