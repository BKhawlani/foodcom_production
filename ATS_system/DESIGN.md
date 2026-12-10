# FOODCOM ATS design

## Workspace

The shell supports recurring candidate review and processing triage. Use one persistent sidebar, a compact top bar with breadcrumbs, and a shared workspace grid. The candidate table and the resume split view are the primary working surfaces. Design references inform density, hierarchy, and keyboard behavior. The workspace has its own layout and type system.

The overview opens with one KPI strip, followed by application activity and preferred fields, then recent applications and the processing queue. The four metrics share a surface and use aligned dividers. The content width determines when the panels stack. On narrow screens, the recent table scrolls within its own region.

The standalone sign-in page uses the shared brand and language switcher. The form provides visible labels, validation near each field, an announced authentication error, and a short demo access section with the sample credentials.

The date selector controls the reporting period. Date ticks and counts are localized, the time axis mirrors in Arabic, and a collapsible table provides the chart data in text. Field bars compare counts against the largest field in the selected period and show the exact count. The processing summary labels its all-time scope.

Candidates uses one compact table with 48px minimum rows. The name link is always available. Filters open in a modal drawer, while applied selections can be cleared in the toolbar. The Columns dialog controls visibility and includes a keyboard-operable size slider for text-heavy columns. Table sorting is communicated with directional icons and `aria-sort`. Horizontal scrolling stays within the labeled table region on narrow displays.

The profile places identity and the selected application's context above a two-pane desktop workspace. Candidate information starts at the reading edge. The separator supports dragging, direction-aware keys, and individual size buttons. The PDF has its own scroll region and can take the full workspace width. Tablet and mobile use information and resume tabs. Section labels identify applicant-submitted, AI-extracted, and processing data. Surface borders and compact text replace decorative profile cards.

AI Monitor places task counts and provider distribution above one sortable table. Search, status, and provider filters are visible together. The task ID opens a details drawer, while the candidate name opens the application tied to that task. The drawer shows timestamps and safe issue descriptions. Simulation is named on the retry control and confirmed in the drawer.

Settings groups workspace controls separately from account, demo permissions, and system information. Changes apply on selection. The default table density is 48px and compact uses a 40px minimum row in Candidates and AI Monitor. Settings reflows into one column on tablets and phones.

## Tokens and typography

| Token | Value |
| --- | --- |
| Page | #F8F9FB |
| Surface | #FFFFFF |
| Secondary surface | #F1F3F5 |
| Divider | #E4E7EC |
| Primary text | #182230 |
| Secondary text | #636D80 |
| Muted text | #626C7C |
| Decorative muted | #98A2B3 |
| Success | #15803D |
| Warning | #B45309 |
| Error | #C81E1E |
| Information and focus | #2563EB |

The secondary, muted, and error text colors meet 4.5:1 on all three neutral surfaces. The original #667085 and #DC2626 fall to 4.47:1 and 4.34:1 on the secondary surface. Use #98A2B3 for decorative marks and #838E9E for control boundaries. Selected navigation uses #1D4ED8 on #EAF1FF. The charcoal primary button and semantic status pairs are defined in `src/shared/styles/tokens.css` alongside the spacing, type weights, sizes, border width, radius, overlay, shadow, and motion variables.

IBM Plex Sans Arabic and Inter load locally through Fontsource at weights 400, 500, and 600. Use 24px/600 for page titles, 18px/600 for sections, 16px/500 for subheadings, 14px/400 for body copy, 13–14px for tables, 12px for secondary labels, and 28–32px for KPI values. Preserve natural Arabic letter spacing and isolate original-language fields.

Use the FOODCOM name as plain interface text until official brand assets are supplied. Accent colors identify actions or communicate semantic states. Light mode is the only color scheme.

## Layout and interactions

- Base spacing unit 4px. Workspace padding is 24px and drops to 16px on mobile. The sidebar is 232px expanded and 64px collapsed. The top bar is 56px. Default rows are 48px. Control and surface radii are 6px and 8px.
- At 768–1023px, the sidebar starts collapsed when there is no saved preference. Below 768px, a modal drawer replaces the rail and opens from inline start. The expanded desktop rail and drawer share navigation markup.
- Give every field a label and every icon-only control an accessible name. Keep wide tables inside their own labelled, keyboard-scrollable region.
- Combine status text with icons. Reserve elevation for overlays and Toast. Use 160ms interaction transitions and honor reduced motion.

## Component library

| Module | Components and behavior |
| --- | --- |
| `controls.tsx` | Button, Input, SearchInput, Select, Checkbox, Radio. Native controls retain keyboard behavior. Field helpers associate hints and errors. Buttons provide disabled and busy states. |
| `data-display.tsx` | DataTable, TableHeader, TableBody, TableRow, TableHeading, TableCell, Pagination, Tabs. Use semantic table markup, localized page counts, and direction-aware Tab arrows. |
| `overlays.tsx` | DropdownMenu, Tooltip, Dialog, Drawer. Menus support arrow keys, Home, End, and Escape. Dialog and Drawer use modal `<dialog>` for focus containment and Escape handling. |
| `feedback.tsx` | StatusIndicator, Skeleton, EmptyState, ErrorState, Toast, Avatar, Divider. Statuses use visible labels and icons. Toast announces through a live region and provides dismissal. |

Review the components at `/__showcase` in Vite development.
