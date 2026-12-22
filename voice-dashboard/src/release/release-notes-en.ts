import type { ReleaseNote } from './release-notes';

type Translation = Omit<ReleaseNote, 'version' | 'date'>;

export const ENGLISH_RELEASES: Record<string, Translation> = {
  '1.4.0': {
    title: 'From data checks to presentations',
    summary: 'Trace figures to their sources, see what a change affects and present live charts in meetings. Available features depend on configuration and permissions.',
    sections: [
      { title: 'Data Studio', items: [
        'Open Lineage to trace datasets, pipelines, charts, dashboards, presentations and KPIs. Expand branches, pan the diagram and select an object for details.',
        'Manage who can use connections and datasets. Owners can transfer ownership to eligible users.',
        'SQL Server previews provide guidance when a query fails. Saving to Parquet depends on approval for each connection.',
      ] },
      { title: 'Workspace and meetings', items: [
        'Build slides in Presentation Designer using charts from Chart Library. Year and branch filters update charts and titles.',
        'Create a meeting step by step, attach a presentation and advance slides with a keyboard or clicker.',
      ] },
      { title: 'Executive Briefing and navigation', items: [
        'Ask CORA by text or voice. The dashboard adapts to questions about profit, revenue, hospital groups and LASIK services.',
        'Find your profile and settings in the three-dot menu. Back to Lobby stays visible in Data Studio and Enterprise Architecture. Compact icons in Enterprise Architecture control the theme, animation and fullscreen mode.',
      ] },
      { title: 'Data health and analysis · where enabled', items: [
        'Select the Data Health icon to check freshness, inspect duplicate rows and find potential unique keys for Forensics.',
        'Open Analyze to explore a pivot table and chart side by side. Drill into transactions, compare periods and save or share the analysis with its layout.',
        'Open the bell for active issues and 30 days of resolved alerts. Telegram can deliver alerts, recovery notices and a daily report at 07:00 Jakarta time.',
      ] },
      { title: 'Organizations · local preview', items: [
        'Sign in on one page and choose an authorized organization. Admins manage invitations, email domains and internal access by organization.',
        'Owners can track user and storage quotas and receive alerts by Telegram and email.',
      ] },
    ],
    evidence: { label: 'Release notes', references: ['CoreAnalytics 1.4.0'], description: 'Module availability depends on the environment and organization settings.' },
  },
  '1.3.4': {
    title: 'Compact Board, weekly Gantt and meeting bookings',
    summary: 'View more tasks on the Board, switch Gantt to weeks and book meetings from the calendar.',
    sections: [
      { title: 'Project Management', items: [
        'Board cards take up less space and show progress below the assignee.',
        'Select the weekly scale on the portfolio Gantt or in Task & Timeline for Monday to Sunday ranges.',
        'Double-click an empty slot to open the meeting form. Right-click to book a meeting or add a temporary block. Meeting IDs also work in browsers without randomUUID.',
      ] },
      { title: 'Application experience', items: [
        'Profile offers a photo, initials color, and a collection of cosmic avatars for user identity.',
        'The Lobby introduces Workspace as a Coming Soon destination for projects and tasks.',
        'Open the version number from the Lobby, Data Studio, and Enterprise Architecture to view release notes.',
      ] },
      { title: 'Data Studio', items: [
        'Dashboard Designer supports HTML templates, component settings, and initial filter values when a dashboard opens.',
        'Chart Library offers combined charts, demographics, and fullscreen 3D views for supported charts.',
      ] },
    ],
    evidence: { label: 'Release notes', references: ['CoreAnalytics 1.3.4'], description: 'Project Management update in Enterprise Architecture.' },
  },
  '1.3.3': {
    title: 'Board view in Project Management',
    summary: 'Track tasks and subtasks by status across projects or open the board in Task & Timeline for a single project.',
    sections: [
      { title: 'Board', items: [
        'Drag a card to another column or use its status menu. Gantt and Board share the same tasks.',
        'Click a card to open its details. Use the plus button in a column to create a task with that status.',
        'The division filter stays active when switching views. Reloading the browser tab restores the last view.',
      ] },
    ],
    evidence: { label: 'Release notes', references: ['CoreAnalytics 1.3.3'], description: 'Project Management update in Enterprise Architecture.' },
  },
  '1.3.2': {
    title: 'Division filter and compact meeting list',
    summary: 'Filter work by division and open meeting details on demand.',
    sections: [
      { title: 'Project Management', items: ['Filter tasks and subtasks by their own division, even when the parent belongs to a different division.', 'Counts and dependency arrows follow the filter. Your choice is saved per project in this browser tab.', 'Saving a subtask returns you to the timeline or its parent task without requiring a page refresh.', 'Meeting & Updates shows titles and participants. Open the details for minutes and approvals, or present slides directly from the list.'] },
    ],
    evidence: { label: 'Release notes', references: ['CoreAnalytics 1.3.2'], description: 'Task & Timeline update in Project Management.' },
  },
  '1.3.1': {
    title: 'Data Studio and Project Management improvements',
    summary: 'Updates to analytics, project management, and the application experience.',
    sections: [
      { title: 'Data Studio', items: ['Improved catalogs, dashboards and loading indicators.', 'Data Forensics shows historical changes and reviewer decisions for protected datasets. The SQL editor remains limited to local testing.'] },
      { title: 'Enterprise Architecture', items: ['Improvements to meetings, tasks, documents and project whiteboards.', 'Updated visual themes and transitions.'] },
    ],
    evidence: { label: 'Release notes', references: ['CoreAnalytics 1.3.1'], description: 'Based on changes prepared in the workspace.' },
  },
  '1.3.0': {
    title: 'Enterprise Architecture & integrated planning',
    summary: 'Strategy, annual planning and project management come together in Enterprise Architecture.',
    sections: [
      { title: 'Enterprise Architecture', items: ['Strategy Atlas connects strategic plans, Corporate KPIs, Annual RKAT and Project Management.', 'Activity plans support presentation narratives, budgets, collaboration and the Balanced Scorecard.', 'Project Management includes Gantt charts, tasks, subtasks, meetings and documents.'] },
      { title: 'Data Studio and user experience', items: ['Private network data sources can be enabled through environment configuration.', 'Updated themes, transitions and Spotlight tutorials.'] },
    ],
    evidence: { label: 'Release notes', references: ['CoreAnalytics 1.3.0'], description: 'Based on application changes prepared for this version.' },
  },
  '1.2.0': {
  "title": "Native Data Intelligence",
  "summary": "Native PostgreSQL and Parquet Data Studio with an expanded connector catalog and a consistent workspace experience.",
  "sections": [
    {
      "title": "New features",
      "items": [
        "Data Studio metadata uses native PostgreSQL paths and Parquet outputs, with native worker, scheduler and reader services.",
        "The connector catalog expands to BigQuery, Azure SQL, MySQL, MariaDB and enterprise connector previews.",
        "Connection Universe presents categorized connectors, logos and theme-aware orbital visuals."
      ]
    },
    {
      "title": "Improvements",
      "items": [
        "Connections, Datasets and ETL inspectors share a consistent layout and compact catalog headers.",
        "Owner avatars and ACL management are restored for STORED datasets and pipelines; ETL output displays the originating pipeline owner.",
        "Include/Exclude column filters and multi-value selection return to STORED and ETL previews."
      ]
    },
    {
      "title": "Usage notes",
      "items": [
        "STORED and ETL filters apply to the current preview page, not the entire Parquet dataset.",
        "Independent ETL output sharing and shared-recipient STORED snapshot access are not confirmed complete; source permissions and PDP remain enforced.",
        "Enterprise connection validation, Viewer/Editor permissions, migrations and production smoke tests remain required.",
        "The notes date is not proof of Harbor publication or production deployment."
      ]
    }
  ],
  "evidence": {
    "label": "Release preparation",
    "references": [
      "Native handoff 2026-11-25",
      "Migration 097 / 098",
      "Data Studio patches 2026-11-26"
    ],
    "description": "Prepared from source handoff and local trial changes; publication and production deployment are not verified."
  }
},
  '1.1.0': {
    title: 'From data to dashboards in one workspace',
    summary: 'A new Lobby, data and access management, chart creation, and Dashboard Designer bring the CoreAnalytics analytics journey together.',
    sections: [
      { title: 'New features', items: [
        'The Lobby is the landing page after login, providing access to dashboards, Data Studio, accounts, guidance, and administration according to user permissions.',
        'Dashboard Designer lets users arrange charts from the Chart Library with drag-and-drop layouts, resizing, content, multiple pages, and save and reopen support.',
        'The Chart Library includes dropdown and date filters for dashboards, plus search and collapsible chart categories.',
        'Datasets can be created from tables or views. A DEV trial for SQL Server also provides a SQL editor with syntax highlighting, column suggestions, and result previews.',
        'Designer dashboards can be shared using ownership and sharing controls like those for datasets and pipelines.',
      ] },
      { title: 'Improvements', items: [
        'Ownership and sharing controls cover more Data Studio objects; owners manage access while source data permissions remain enforced.',
        'The scheduler and worker have a signed BEAM route for metadata and job operations in DEV.',
        'Catalogs and menu panels have a more consistent appearance, with animated transitions between the Lobby and Data Studio.',
        'The voice assistant is named CORA; Lobby and Data Studio Spotlight tours are separate, and Executive Briefing narration follows the English or Indonesian language setting.',
        'The language selector is available at login, in the Lobby, and in Data Studio; translation of other interface elements and voice commands is still in progress.',
        'Theme animation and Aurora rendering have been adjusted for a more comfortable experience.',
      ] },
      { title: 'Usage notes', items: [
        'Dashboard sharing requires separate access to its charts and source datasets for content to load.',
        'SQL integration, dashboard sharing, the BEAM worker, and viewer workflows still need thorough testing in the target environment before production use.',
        'SQL Query Dataset in DEV runs with the Connection account’s permissions; use an appropriately restricted source account.',
      ] },
    ],
    evidence: { label: 'Changes since 1.0.4', references: ['baseline-before-ownership', 'cac0fae', 'ee69811', 'Local changes through 15 November 2026'], description: 'Compiled from Git history and local changes. The date is when the notes were prepared, not proof that an image was built or published.' },
  },
  '1.0.4': {
    title: 'One experience, eight visual identities',
    summary: 'More consistent themes, distinct orbital identities, and release information accessible from the Login Portal.',
    sections: [
      { title: 'New features', items: [
        'Lunar Eclipse introduces an eclipse orb with an ice-cyan corona, orbiting particles, and an indigo-violet atmosphere matching the CoreAnalytics logo.',
        'Eight themes are available: Cosmic Black, Aurora, Solaris, Obsidian, Quartz, Horizon, Skywave, and Lunar Eclipse.',
        'The version number in the Login Portal header opens release notes and previous versions.',
      ] },
      { title: 'Improvements', items: [
        'The centralized Theme System keeps colors, surfaces, and controls consistent across pages.',
        'The Skywave orb has surface depth, cyan-violet plasma, stars, and a softer glow.',
        'Lunar Eclipse animations were slowed by approximately 25%: corona 12 seconds, particles 24 seconds, and atmosphere 22 seconds.',
        'Horizon and Skywave display names were simplified while preserving saved theme selections.',
        'The theme chooser adapts to available space, supports scrolling, arrow keys, Home/End, and Escape.',
      ] },
      { title: 'Fixes', items: [
        'Improved Skywave Profit & Loss title, account name, and prior-year YTD readability, including fullscreen.',
        'The theme list is no longer clipped on short screens or phones.',
        'Lunar Eclipse animation remains active with macOS Reduced Motion enabled, as configured for this theme.',
        'The app version was aligned with image tag v1.0.4; mismatches are checked before builds.',
      ] },
    ],
    evidence: { label: 'Application release notes', references: ['1308b46', 'Local V1.0.4 changes'], description: 'Compiled from the Theme System refactor in Git and subsequent Login Portal changes. This is not evidence of the image upload time.' },
  },
  '1.0.3': {
    title: 'Executive Briefing & JEC visual identity',
    summary: 'Dashboard snapshot as the image configuration moved from v1.0.1 to v1.0.3, introducing Executive Briefing and developing the JEC look.',
    sections: [
      { title: 'New features', items: [
        'Executive Briefing added overview, executive summary, revenue, profitability, balance sheet, and service scenes.',
        'Friday narration and voice-triggered briefings include automatic playback when the briefing page is ready.',
        'JEC Horizon and JEC Skywave introduced static and immersive themes with clinical blue tones.',
        'A JEC-specific Friday orb was added to the Login Portal with listening, speaking, authenticating, verified, and charging states.',
      ] },
      { title: 'Improvements', items: [
        'Mobile voice login gained a focused authentication view.',
        'Friday can open a follow-up command window after biometric login.',
        'Daily Tracking and JEC chart fullscreen views use a dark stage for readability.',
        'Revenue, material, and doctor fee summary tables received presentation and styling updates.',
      ] },
      { title: 'Fixes', items: [
        'The Demography card maximize button remains visible and separate from the Patient Mix label.',
        'Healthcare dropdowns, Company Performance view switching, and responsive elements were adjusted.',
        'The briefing auto-run trigger is retained until the page is ready, including during React remount checks.',
      ] },
    ],
    evidence: { label: 'Dashboard v1.0.3 image configuration archive', references: ['d9cee70', 'Range 0cc508a → d9cee70'], description: 'The dashboard v1.0.3 tag appears in docker-compose.prod.yml at commit d9cee70 on 3 November 2026. Details compare source changes against the v1.0.1 snapshot. Docker build or push times are not recorded.' },
  },
  '1.0.2': {
    title: 'Executive Briefing & mobile experience refinements',
    summary: 'Improvements to Executive Briefing presentation, navigation, Friday narration, and mobile voice login.',
    sections: [
      { title: 'Features and experience', items: [
        'Mobile Voice Login uses an orb-focused view during listening, authentication, and verification.',
        'The login form is temporarily hidden during voice authentication and restored when authentication fails.',
        'Executive Briefing offers a more comfortable mobile presentation with accessible navigation.',
      ] },
      { title: 'Improvements', items: [
        'Executive Briefing V5.2 improves the mobile Balance Sheet and keeps navigation visible.',
        'Executive Briefing highlights follow the content described by Friday narration.',
        'Executive Briefing V5.6 uses a more natural scroll for long content.',
        'Auto-scroll and highlights help align audio narration with displayed information.',
        'Labels and information readability were improved for presentations.',
      ] },
      { title: 'Fixes', items: [
        'Fixed content clipping and nested scrolling in Executive Briefing.',
        'Fixed Balance Sheet layout and navigation on mobile screens.',
        'Improved the return to the login form after unsuccessful voice authentication.',
        'Reduced the risk of briefing content being obscured or inaccessible on small screens.',
      ] },
      { title: 'Deployment', items: [
        'Dashboard image v1.0.2 appears in deployment history with image ID 0455cd8a7254.',
        'Dashboard v1.0.2 was recorded running with voice-auth backend v1.0.1.',
        'Container distribution preparation included linux/amd64 images and a container registry.',
      ] },
    ],
    evidence: { label: 'Reconstructed v1.0.2 development history', references: ['CoreAnalyticsV2 discussions, 29–30 October 2026', 'Executive Briefing V5.2', 'Executive Briefing V5.6', 'Dashboard image 0455cd8a7254'], description: 'Compiled from CoreAnalyticsV2 development conversations on 29–30 October 2026. The date reflects development activity. The scope has not been verified against a dedicated v1.0.2 source snapshot or Git comparison.' },
  },
  '1.0.1': {
    title: 'Access, dashboard & voice navigation foundations',
    summary: 'The first snapshot recording production dashboard image v1.0.1, covering user access and dashboard development before the first phase was finalized.',
    sections: [
      { title: 'Features in this version', items: [
        'The Login Portal supports voice and password authentication with the Friday experience.',
        'Management modules provide user, group, permission, and voice profile administration.',
        'My Account offers password changes and voice profile management after identity verification.',
        'Onboarding guidance with narration is available for the Login Portal and post-login experience.',
        'Company Performance, Daily Tracking, and IOL Usage dashboards include charts and fullscreen options.',
        'Cosmic Black, Aurora, Solaris, Obsidian, and Quartz themes were available in this snapshot.',
      ] },
      { title: 'Improvements', items: [
        'The voice command guide covers global navigation, Company Performance, and Daily Tracking.',
        'Voice commands can select or reset healthcare using branch, business unit, site, and node names.',
        'Period, YTD, and chart fullscreen controls were refined for daily and per-channel analysis.',
        'Mobile layouts, financial tables, and comparison controls were updated during early development.',
      ] },
      { title: 'Fixes', items: [
        'Healthcare voice matching accounts for aliases and avoids ambiguous selections.',
        'Voice and manual healthcare selection use the same dashboard application state.',
        'Command resolution prioritizes the active dashboard context to avoid triggering global navigation and dashboard actions simultaneously.',
      ] },
    ],
    evidence: { label: 'Dashboard v1.0.1 image configuration archive', references: ['0cc508a', '55c37f9', 'd624ce7', 'c45ce81', 'b7fa02b'], description: 'The production dashboard v1.0.1 configuration first appears at commit 0cc508a on 30 October 2026. This summarizes that snapshot and preceding source changes, not the exact first publication date of each feature.' },
  },
};
