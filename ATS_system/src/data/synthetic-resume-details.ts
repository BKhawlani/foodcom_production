import type { ExtractedResume } from '../domain/recruitment'

type ResumeDetails = Pick<ExtractedResume, 'summary' | 'experience' | 'certifications' | 'languages'>

export const resumeDetails: Readonly<Partial<Record<string, ResumeDetails>>> = {
  'candidate-1': {
    summary: 'أخصائية ضمان جودة في تصنيع الأغذية. أتابع نقاط التحكم الحرجة وأراجع سجلات الإنتاج وأعمل مع فرق التشغيل على إجراءات التصحيح.',
    experience: [
      { title: 'أخصائية ضمان الجودة', employer: 'مصنع سنابل الأغذية التجريبي', start: '2022', end: null,
        description: 'مراجعة سجلات درجات الحرارة ونقاط التحكم الحرجة. تنسيق التدقيق الداخلي ومتابعة إغلاق الإجراءات التصحيحية مع فريق الإنتاج.' },
      { title: 'مراقبة جودة', employer: 'مخبز الساحل التجريبي', start: '2019', end: '2022',
        description: 'فحص المواد الواردة وتوثيق ملاحظات خطوط التعبئة وإعداد تقارير الجودة الأسبوعية.' },
    ],
    certifications: [{ name: 'تدريب مبادئ HACCP', issuer: 'مركز سلامة الأغذية التجريبي', issuedOn: '2023' }],
    languages: [{ name: 'العربية', proficiency: 'اللغة الأم' }, { name: 'الإنجليزية', proficiency: 'متوسط' }],
  },
  'candidate-2': {
    summary: 'Production supervisor in packaged food manufacturing. Coordinates shift handovers, capacity plans, and daily line performance with maintenance and quality teams.',
    experience: [
      { title: 'Production Supervisor', employer: 'Harbor Foods (fictional)', start: '2021', end: null,
        description: 'Set daily line priorities and staffing plans. Review downtime, coordinate changeovers, and follow up on corrective actions.' },
      { title: 'Production Coordinator', employer: 'Coastal Packaging (fictional)', start: '2015', end: '2021',
        description: 'Prepared shift schedules, tracked material availability, and maintained production handover records.' },
    ],
    certifications: [{ name: 'Lean manufacturing training', issuer: 'Harbor Training Centre (fictional)', issuedOn: '2022' }],
    languages: [{ name: 'English', proficiency: 'Professional working proficiency' }, { name: 'Arabic', proficiency: 'Native' }],
  },
  'candidate-3': {
    summary: 'منسق لوجستي يتابع حركة الشحنات وجداول التسليم ويطابق سجلات المخزون مع عمليات الاستلام.',
    experience: [{ title: 'منسق الخدمات اللوجستية', employer: 'مستودعات الميناء التجريبية', start: '2022', end: null,
      description: 'متابعة مواعيد التسليم وتجهيز سجلات الاستلام والتنسيق مع فريق المخزون.' }],
    certifications: null,
    languages: [{ name: 'العربية', proficiency: null }],
  },
  'candidate-4': {
    summary: 'Food safety specialist focused on sanitation verification, audit preparation, and incident documentation in food production.',
    experience: [{ title: 'Food Safety Specialist', employer: 'Valley Food Works (fictional)', start: '2018', end: null,
      description: 'Reviewed sanitation checks, maintained corrective-action records, and helped prepare supplier audit evidence.' }],
    certifications: null,
    languages: [{ name: 'English', proficiency: null }],
  },
  'candidate-7': {
    summary: 'محاسبة تكاليف تتابع استهلاك المواد ومطابقة حركة المخزون وتعد تقارير تكاليف الإنتاج.',
    experience: [{ title: 'محاسبة تكاليف', employer: 'وحدة الأغذية التجريبية', start: '2022', end: null,
      description: 'مراجعة الفروقات بين الاستهلاك الفعلي والمخطط وتجميع بيانات التكلفة الشهرية.' }],
    certifications: null, languages: null,
  },
}
