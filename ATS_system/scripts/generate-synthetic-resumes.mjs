import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const output = new URL('../src/data/resumes/', import.meta.url)
const fontFiles = [
  ['Inter', 400, '@fontsource/inter/files/inter-latin-400-normal.woff2'],
  ['Inter', 600, '@fontsource/inter/files/inter-latin-600-normal.woff2'],
  ['Plex', 400, '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-400-normal.woff2'],
  ['Plex', 600, '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-600-normal.woff2'],
]
const fontCss = (await Promise.all(fontFiles.map(async ([family, weight, path]) => {
  const font = await readFile(new URL(`../node_modules/${path}`, import.meta.url), 'base64')
  return `@font-face{font-family:${family};font-weight:${weight};src:url(data:font/woff2;base64,${font}) format('woff2')}`
}))).join('')

const entity = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
function escape(value) {
  return String(value ?? '').replace(/[&<>"]/g, (character) => entity[character])
}

function renderResume({ id, name, language, version, content }) {
  const arabic = language === 'ar'
  const labels = arabic ? {
    resume: 'السيرة الذاتية', synthetic: 'وثيقة تجريبية', summary: 'الملخص المهني', experience: 'الخبرة العملية',
    education: 'التعليم', skills: 'المهارات', certifications: 'الشهادات والتدريب', languages: 'اللغات',
    version: 'الإصدار', continued: 'المؤهلات والمهارات',
  } : {
    resume: 'Curriculum vitae', synthetic: 'Synthetic sample', summary: 'Professional summary', experience: 'Work experience',
    education: 'Education', skills: 'Skills', certifications: 'Certifications and training', languages: 'Languages',
    version: 'Version', continued: 'Qualifications and skills',
  }
  function section(title, body) {
    return body ? `<section><h2>${title}</h2>${body}</section>` : ''
  }
  function entry(title, details, description) {
    return `<div class="entry"><strong><bdi>${escape(title)}</bdi></strong>${details.length ? `<p class="details">${details.map((part) => `<bdi>${escape(part)}</bdi>`).join(' · ')}</p>` : ''}${description ? `<p>${escape(description)}</p>` : ''}</div>`
  }
  const identity = `<header><div><strong>${labels.resume}</strong><p>${labels.synthetic}</p></div><bdi>${escape(id)}</bdi></header>`
  const education = section(labels.education, content.education?.map((item) => entry(item.qualification, [item.specialization, item.institution, item.completionYear].filter(Boolean))).join(''))
  const qualifications = [
    section(labels.skills, content.skills?.length ? `<ul>${content.skills.map((item) => `<li><bdi>${escape(item.name)}</bdi></li>`).join('')}</ul>` : ''),
    section(labels.certifications, content.certifications?.map((item) => entry(item.name, [item.issuer, item.issuedOn].filter(Boolean))).join('')),
    section(labels.languages, content.languages?.map((item) => entry(item.name, [item.proficiency].filter(Boolean))).join('')),
  ].join('')
  const twoPages = Boolean(content.experience?.length && qualifications)
  return `<!doctype html><html lang="${language}" dir="${arabic ? 'rtl' : 'ltr'}"><meta charset="utf-8"><title>${escape(name)} – ${labels.resume}</title>
    <style>${fontCss}
    @page{size:A4;margin:19mm 19mm 17mm} *{box-sizing:border-box}
    body{font-family:${arabic ? 'Plex,Inter' : 'Inter'},sans-serif;font-size:16px;line-height:1.52;color:#182230;margin:0}
    header{display:flex;justify-content:space-between;align-items:start;padding-bottom:15px;border-bottom:1px solid #aab5c3}
    header p,.details{color:#485669} header p{margin:2px 0 0}
    h1{font-size:34px;line-height:1.2;margin:28px 0 6px;font-weight:600}
    h2{font-size:16px;margin:0 0 8px;font-weight:600;color:#233247}
    p{margin:0 0 5px} section{margin-top:23px;padding-top:13px;border-top:1px solid #d9dee5}
    .role{font-size:18px;color:#485669}.entry{margin:0 0 12px}.details{font-size:14px}
    ul{margin:0;padding-inline-start:20px}.second{break-before:page}.version{color:#485669;margin-top:9px;font-size:12px}
    </style>
    ${identity}<h1><bdi>${escape(name)}</bdi></h1>${content.currentTitle ? `<p class="role">${escape(content.currentTitle)}</p>` : ''}
    <p class="version">${labels.version} ${new Intl.NumberFormat(arabic ? 'ar-u-nu-arab' : 'en').format(version)}</p>
    ${section(labels.summary, content.summary ? `<p>${escape(content.summary)}</p>` : '')}
    ${section(labels.experience, content.experience?.map((item) => entry(item.title, [item.employer, item.start, item.end].filter(Boolean), item.description)).join(''))}
    ${education}${twoPages ? `<div class="second">${identity}<h1>${labels.continued}</h1>${qualifications}</div>` : qualifications}
    </html>`
}

const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false }, cacheDir: 'node_modules/.vite-resume-generator' })
const documents = []
try {
  const { createSyntheticSnapshot } = await vite.ssrLoadModule('/src/data/synthetic-recruitment.ts')
  createSyntheticSnapshot(new Date('2026-12-09T12:00:00Z'), (document) => documents.push(document))
} finally {
  await vite.close()
}
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.FOODCOM_CHROMIUM_PATH || undefined })
try {
  const page = await browser.newPage()
  for (const document of documents) {
    await page.setContent(renderResume(document))
    await page.evaluate(() => window.document.fonts.ready)
    await page.pdf({ path: fileURLToPath(new URL(`${document.id}.pdf`, output)), preferCSSPageSize: true, printBackground: true, tagged: true })
  }
  console.log(`Generated ${documents.length} synthetic resumes.`)
} finally {
  await browser.close()
}
