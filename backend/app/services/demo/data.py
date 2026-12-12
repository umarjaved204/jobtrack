"""What every demo account (and the dev seed) is filled with: companies, roles, believable
paths through the pipeline, notes, resumes and people. All fictional apart from the company
names; the postings, salaries and outcomes are invented."""

from app.models.enums import ApplicationStatus, WorkMode

S = ApplicationStatus

DEMO_NAME = "Sam Okafor"
RANDOM_SEED = 20261117
HISTORY_DAYS = 90
# How many applications a visitor's demo gets (the dev seed creates one per company).
# Creating them takes most of the time on the free host's 0.1 CPU; with this many (and this
# random seed) every stage still has at least one. tests/test_demo.py checks that.
DEMO_APPLICATIONS = 26

TAGS = [
    ("Remote", "cobalt"),
    ("Referral", "forest"),
    ("Dream job", "vermilion"),
    ("Fintech", "plum"),
    ("Visa sponsorship", "ochre"),
    ("Startup", "teal"),
]

COMPANIES = [
    "Monzo", "Wise", "Octopus Energy", "Deliveroo", "Revolut", "Starling Bank", "Skyscanner",
    "Ocado Technology", "Trainline", "Citymapper", "Depop", "ASOS", "Farfetch", "Zopa", "Cleo",
    "Thought Machine", "Snyk", "Darktrace", "Spotify", "Figma", "Canva", "Atlassian", "Shopify",
    "GitLab", "Elastic", "Intercom", "Duolingo", "Linear", "Vercel", "Supabase", "PostHog",
    "Algolia", "Contentful", "Miro", "Personio", "GOV.UK", "BBC", "Arm", "Bumble", "Moonpig",
]  # fmt: skip
ROLES = [
    "Frontend Engineer",
    "Senior Frontend Engineer",
    "Full-stack Engineer",
    "Product Engineer",
    "Software Engineer, Payments",
    "Design Systems Engineer",
    "Senior Software Engineer (TypeScript)",
    "React Developer",
]
LOCATIONS = [
    ("London", WorkMode.HYBRID),
    ("London", WorkMode.ONSITE),
    ("Manchester", WorkMode.HYBRID),
    ("Edinburgh", WorkMode.HYBRID),
    ("Bristol", WorkMode.HYBRID),
    ("Cambridge", WorkMode.ONSITE),
    ("Remote (UK)", WorkMode.REMOTE),
    ("Remote (Europe)", WorkMode.REMOTE),
]
SOURCES = ["LinkedIn", "Company website", "Referral", "Otta", "Indeed", "Recruiter", "Hacker News"]

# Believable paths through the pipeline, with weights. Each step happens 2-12 days after
# the previous one; a step that would land in the future isn't taken yet (so recent
# applications are naturally earlier in their path).
PATHS: list[tuple[list[ApplicationStatus], int]] = [
    ([S.WISHLIST], 5),
    ([S.WISHLIST, S.APPLIED], 3),
    ([S.APPLIED], 9),
    ([S.APPLIED, S.REJECTED], 8),
    ([S.APPLIED, S.SCREENING, S.REJECTED], 4),
    ([S.APPLIED, S.SCREENING, S.INTERVIEW], 4),
    ([S.APPLIED, S.SCREENING, S.INTERVIEW, S.REJECTED], 3),
    ([S.WISHLIST, S.APPLIED, S.SCREENING, S.INTERVIEW, S.OFFER], 1),
    ([S.APPLIED, S.SCREENING, S.INTERVIEW, S.OFFER], 1),
    ([S.APPLIED, S.WITHDRAWN], 1),
    ([S.APPLIED, S.SCREENING, S.WITHDRAWN], 1),
]

NOTES: dict[ApplicationStatus, list[str]] = {
    S.APPLIED: [
        "Tailored the resume around design systems work.",
        "Applied with a short cover note about the payments migration project.",
    ],
    S.SCREENING: [
        "Recruiter call went well. Asked about hybrid days and the on-call rota.",
        "30-minute intro call booked. Prepare the 'why this company' answer.",
    ],
    S.INTERVIEW: [
        "Take-home: build a small accessible data table. Due in five days.",
        "Pairing interview with two engineers. Felt good about the testing discussion.",
        "System design round next: read up on offline-first sync.",
    ],
    S.OFFER: ["Offer received. Asked for the full benefits pack before negotiating."],
    S.REJECTED: [
        "Rejected after the final round. Feedback: wanted more backend depth.",
        "Automated rejection, no feedback.",
    ],
    S.WITHDRAWN: ["Withdrew: the role turned out to be mostly backend."],
}

# Three versions sent over the search (v1 archived once v2 replaced it) and an unused draft.
_CONTACT = "London | sam.okafor@jobtrack-demo.com | github.com/sam-okafor-demo"
RESUMES: list[tuple[str, str]] = [
    (
        "Frontend v1 (general)",
        f"""Sam Okafor
{_CONTACT}

Frontend engineer with five years of experience building web apps in React and TypeScript.

Experience
Frontend Engineer, Halden Insurance (2022 to now)
- Rebuilt the quote journey in React and TypeScript; conversion up 12%.
- Introduced Jest and React Testing Library; coverage from 20% to 75%.
- Worked with designers on a shared component library.

Junior Developer, Northgate Digital (2020 to 2022)
- Built marketing sites and dashboards with React, Sass and REST APIs.

Skills
React, TypeScript, JavaScript, HTML, CSS, Sass, Jest, React Testing Library, Git, REST""",
    ),
    (
        "Frontend v2 (design systems)",
        f"""Sam Okafor
{_CONTACT}

Frontend engineer focused on design systems and accessibility. Five years of React and
TypeScript, most recently leading a component library used by six product teams.

Experience
Frontend Engineer, Halden Insurance (2022 to now)
- Led the design system: 60 accessible components, Storybook docs, visual regression tests.
- Audited the quote journey against WCAG 2.2 AA and fixed 40+ issues with the team.
- Rebuilt the quote journey in React and TypeScript; conversion up 12%.

Junior Developer, Northgate Digital (2020 to 2022)
- Built marketing sites and dashboards with React, Sass and REST APIs.

Skills
React, TypeScript, design systems, Storybook, accessibility (WCAG, ARIA), CSS architecture,
Tailwind CSS, Jest, React Testing Library, Playwright, Figma""",
    ),
    (
        "Frontend v3 (product)",
        f"""Sam Okafor
{_CONTACT}

Product-minded frontend engineer. I ship measurable improvements to customer journeys,
from research to release, with strong foundations in accessibility and testing.

Experience
Frontend Engineer, Halden Insurance (2022 to now)
- Owned the quote journey end to end: A/B tests, analytics, React and TypeScript rebuild;
  conversion up 12% and support tickets down 18%.
- Led the design system (60 accessible components, Storybook, visual regression tests).
- Mentored two junior engineers; ran the frontend guild's monthly sessions.

Junior Developer, Northgate Digital (2020 to 2022)
- Built dashboards with React, D3 and REST APIs for logistics clients.

Skills
React, TypeScript, Next.js, Node.js, GraphQL, PostgreSQL basics, experimentation,
product analytics, accessibility, Playwright, CI/CD""",
    ),
    (
        "Full-stack draft",
        f"""Sam Okafor
{_CONTACT}

Draft: frontend engineer moving towards full-stack work with Node.js, PostgreSQL and React.""",
    ),
]
DEFAULT_RESUME = "Frontend v3 (product)"

RECRUITERS = ["Daniel Okoro", "Hannah Price", "Ravi Menon", "Chloe Martin", "Tom Fletcher"]
MANAGERS = ["Priya Shah", "Marcus Lee", "Elena Rossi", "Kwame Mensah", "Sofia Novak"]
