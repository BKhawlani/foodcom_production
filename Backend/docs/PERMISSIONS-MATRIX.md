# Permissions matrix

| Role | Initial grants |
|---|---|
| Super Admin | All implemented ATS and admin grants. |
| HR Manager | All implemented ATS grants. |
| Recruiter | Same read grants as Viewer plus candidate corrections and application updates. |
| Interviewer | Job reads. The current baseline confers no candidate or resume access. Assignment-aware interview access must be built before adding it. |
| Viewer | Candidate, application, job, AI status and reporting reads, and inline resume viewing. |

ATS catalog: ats.candidates.read, ats.candidates.update, ats.applications.read, ats.applications.update, ats.jobs.read, ats.jobs.create, ats.jobs.update, ats.jobs.delete, ats.resumes.view, ats.resumes.download, ats.ai.read, ats.ai.retry, ats.reports.read.

Administrator catalog: admin.users.read, admin.users.create, admin.users.update, admin.users.disable, admin.roles.manage, admin.sessions.manage, admin.audit.read, admin.settings.manage.

Custom role grants are a union of assigned permission sets. Viewing protected scoped resources can return 404 when authorization fails. No export, interview workflow or CMS privileges are seeded ahead of implementation.
