import { z } from 'zod';

const line = (max: number) => z.string().trim().min(1).max(max);
const copy = (max: number) => z.string().trim().min(1).max(max);
const href = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine(
    (value) => value.startsWith('/') || value.startsWith('#') || value.startsWith('https://'),
    'Use a site path or an https link.',
  );

const picture = z
  .string()
  .trim()
  .max(300)
  .refine(
    (value) =>
      value.length === 0 ||
      value.startsWith('/cms/') ||
      value.startsWith('/images/') ||
      value.startsWith('https://'),
    'Use an uploaded image or an https link.',
  );

const eventCategories = ['government', 'community', 'education', 'social', 'religious', 'program'] as const;

export const landingSchema = z
  .object({
    hero: z
      .object({
        eyebrow: line(120),
        title: line(160),
        accent: line(160),
        subtitle: line(80),
        searchPlaceholder: line(160),
        searchHint: line(240),
        searchButton: line(40),
        slides: z
          .array(
            z
              .object({
                src: picture.refine((value) => value.length > 0, 'Add an image.'),
                alt: line(200),
                objectPosition: z.string().trim().min(1).max(40).optional(),
              })
              .strict(),
          )
          .max(8)
          .optional(),
        image: picture.optional(),
      })
      .strict(),
    tiers: z
      .array(
        z.object({ code: line(4), title: line(80), detail: line(120) }).strict(),
      )
      .min(1)
      .max(6),
    featuresTitle: line(80),
    featuresImage: picture.optional(),
    features: z.array(z.object({ title: line(80), description: copy(400) }).strict()).min(1).max(8),
    howItWorks: z
      .object({
        eyebrow: line(80),
        title: line(160),
        steps: z.array(z.object({ title: line(80), description: copy(400) }).strict()).min(1).max(6),
        image: picture.optional(),
      })
      .strict(),
    startHere: z
      .object({
        eyebrow: line(80),
        title: line(160),
        description: copy(400),
        placeholder: line(160),
        hint: line(240),
        button: line(40),
        image: picture.optional(),
      })
      .strict(),
    trust: z
      .object({
        eyebrow: line(80),
        title: line(160),
        description: copy(400),
        report: line(160),
        reportButton: line(40),
        principles: z.array(z.object({ title: line(80), description: copy(400) }).strict()).min(1).max(8),
        image: picture.optional(),
      })
      .strict(),
    tools: z
      .object({
        eyebrow: line(80),
        title: line(200),
        description: copy(500),
        items: z
          .array(
            z.object({ title: line(80), description: copy(500), href: href, linkLabel: line(40) }).strict(),
          )
          .min(1)
          .max(8),
        image: picture.optional(),
      })
      .strict(),
    events: z
      .object({
        eyebrow: line(80),
        title: line(200),
        description: copy(500),
        button: line(60),
        items: z
          .array(
            z
              .object({
                id: z.string().trim().min(1).max(80).regex(/^[a-z0-9-]+$/),
                category: z.enum(eventCategories),
                format: line(40),
                startsAt: z.string().trim().min(10).max(40),
                title: line(120),
                location: line(160),
                summary: copy(500),
                note: line(80),
              })
              .strict(),
          )
          .max(40),
        image: picture.optional(),
      })
      .strict(),
    pricing: z.object({ eyebrow: line(80), title: line(240), description: copy(400), image: picture.optional() }).strict(),
    contact: z.object({ eyebrow: line(80), title: line(160), description: copy(400), image: picture.optional() }).strict(),
    mobile: z
      .object({
        eyebrow: line(80),
        title: line(160),
        body: copy(500),
        note: line(240),
        image: picture.optional(),
      })
      .strict(),
    install: z
      .object({
        eyebrow: line(80),
        title: line(80),
        description: copy(400),
        button: line(40),
        benefits: z.array(line(200)).min(1).max(6),
        platforms: z
          .array(
            z
              .object({
                id: z.enum(['ios', 'desktop']),
                title: line(80),
                browser: line(80),
                steps: z.array(line(200)).min(1).max(4),
              })
              .strict(),
          )
          .length(2),
        image: picture.optional(),
      })
      .strict(),
    faq: z
      .object({
        title: line(160),
        prompt: line(160),
        link: line(40),
        items: z.array(z.object({ question: line(200), answer: copy(2000) }).strict()).max(30),
        image: picture.optional(),
      })
      .strict(),
    about: z
      .object({
        eyebrow: line(80),
        title: line(200),
        paragraphs: z.array(copy(1000)).min(1).max(8),
        link: line(80),
        image: picture.optional(),
        values: z.array(z.object({ title: line(80), description: copy(500) }).strict()).min(1).max(6),
      })
      .strict()
      .optional(),
    finalCta: z
      .object({
        title: line(200),
        accent: line(40),
        body: copy(300),
        button: line(40),
        href: href,
        image: picture.optional(),
      })
      .strict(),
  })
  .strict();

export type LandingDocument = z.infer<typeof landingSchema>;

export const defaultLanding: LandingDocument = {
  hero: {
    eyebrow: 'Your community. Your voice. Your information.',
    title: 'Know Who Represents You.',
    accent: 'Know What’s Happening',
    subtitle: 'Around You.',
    searchPlaceholder: 'Enter address or ZIP code (e.g. 20001)',
    searchHint: 'Your location is used only to identify relevant civic jurisdictions.',
    searchButton: 'Find Civic Card',
    slides: [
      {
        src: '/images/hero-img.png',
        alt: 'A city sidewalk with an American flag hanging from a stone building.',
        objectPosition: '62% center',
      },
      {
        src: '/images/hero-sf-chronicle.png',
        alt: 'The San Francisco Chronicle building on a city corner under an overcast sky.',
        objectPosition: 'center 35%',
      },
      {
        src: '/images/hero-capitol.png',
        alt: 'The United States Capitol dome framed at the end of a city street.',
        objectPosition: 'center 30%',
      },
    ],
  },
  tiers: [
    { code: 'US', title: 'Federal Delegation', detail: '2 Senators • 1 Representative' },
    { code: 'ST', title: 'State Officials', detail: 'Governor • State Senate Dist 2' },
    { code: 'LC', title: 'Local Government', detail: 'Mayor • Ward Council Member' },
  ],
  featuresTitle: 'Why use CivicLink',
  features: [
    {
      title: 'Official Information',
      description: 'Sourced directly from verified government records & registries.',
    },
    {
      title: 'Location-Based Results',
      description: 'Tailored to your exact federal, state & local voting boundaries.',
    },
    {
      title: 'Privacy-Focused',
      description: 'No tracking, no selling data, no voter history or party records kept.',
    },
    {
      title: 'Built for Communities',
      description: 'Nonprofit, non-partisan, 100% accessible public service.',
    },
  ],
  howItWorks: {
    eyebrow: 'How it works',
    title: 'Get connected in three steps',
    steps: [
      {
        title: 'Enter your location',
        description: 'Type your address or ZIP code to immediately locate your community.',
      },
      {
        title: 'See your Civic Card',
        description: 'Your officials, representative jurisdictions, and districts in one coherent view.',
      },
      {
        title: 'Stay connected',
        description: 'Follow offices and get a notification when a record you follow changes.',
      },
    ],
  },
  startHere: {
    eyebrow: 'Start here',
    title: 'Who represents you?',
    description: 'Enter your address to see your federal, state, and local officials – and the districts you live in.',
    placeholder: '123 Main St, Anytown, USA',
    hint: 'Example: 123 Main St, Anytown, USA or 12345',
    button: 'Find',
  },
  trust: {
    eyebrow: 'Trust',
    title: 'Information you can trust',
    description: 'We organize civic information from verified public sources and work continuously to keep it accurate.',
    report: 'See something wrong? Help us fix it immediately.',
    reportButton: 'Report a correction',
    principles: [
      {
        title: 'Official sources',
        description: 'Data comes directly from official public records, city charters, and legislative rosters.',
      },
      {
        title: 'Privacy first',
        description: 'We use your location solely to show relevant local results. No personal profiling.',
      },
      {
        title: 'Clear sourcing',
        description: 'Every record explicitly discloses its originating agency, timestamp, and update schedule.',
      },
      {
        title: 'Quality checks',
        description: 'Our automated routines and community editors review and correct entries around the clock.',
      },
    ],
  },
  tools: {
    eyebrow: 'Comprehensive civic tools',
    title: 'Everything You Need to Stay Connected to Your Community',
    description:
      'From discovering your elected representatives to finding events and programs near you, CivicLink brings important civic information together in one simple experience.',
    items: [
      {
        title: 'Find Your Representatives',
        description:
          'Discover the elected officials who represent your address at federal, state, and local levels with clear committee assignments.',
        href: '/#start-here',
        linkLabel: 'View Representatives',
      },
      {
        title: 'Your Civic Card',
        description:
          'See your representatives, districts, important contacts, and civic information in one personalized, easily shareable view.',
        href: '/#start-here',
        linkLabel: 'View Civic Card',
      },
      {
        title: 'Explore Local Events',
        description:
          'Find seminars, government programs, community gatherings, religious events, social activities, and public hearings.',
        href: '/events',
        linkLabel: 'Explore Events',
      },
      {
        title: 'Follow What Matters',
        description:
          'Follow representatives, districts, topics, and events and receive relevant, non-spam notifications on your preferred channels.',
        href: '/me/notifications',
        linkLabel: 'Set Up Alerts',
      },
      {
        title: 'Contact the Right Office',
        description:
          'Tell us what you need and our intelligent civic triage finds the appropriate agency or public resource without red tape.',
        href: '/#contact',
        linkLabel: 'Get Help',
      },
      {
        title: 'Explore Your District',
        description:
          'Understand your district boundaries, precinct coordinates, and how your neighborhood connects to democratic representation.',
        href: '/#start-here',
        linkLabel: 'Explore Map',
      },
    ],
  },
  events: {
    eyebrow: 'Local engagement',
    title: 'What’s Happening in Your Community?',
    description:
      'Discover seminars, government town halls, community meetings, religious events, workshops, and volunteer programs around you.',
    button: 'Explore All Events',
    items: [
      {
        id: 'neighborhood-forum',
        category: 'community',
        format: 'Free Entry',
        startsAt: '2026-10-18T18:00:00Z',
        title: 'Neighborhood Community Forum',
        location: 'Ward 4 Community Center, Main Rm',
        summary: 'Join neighbors, community organizers, and local leaders for an open discussion.',
        note: 'Open to Public',
      },
      {
        id: 'town-hall',
        category: 'government',
        format: 'Official Hearing',
        startsAt: '2026-10-21T17:30:00Z',
        title: 'Local Government Town Hall',
        location: 'Civic Plaza Main Assembly Hall',
        summary:
          'Public question & answer session with municipal council members regarding the upcoming budget.',
        note: 'Live Streamed',
      },
      {
        id: 'leadership-seminar',
        category: 'education',
        format: 'Workshop',
        startsAt: '2026-10-24T10:00:00Z',
        title: 'Community Leadership Seminar',
        location: 'Central Public Library, Room B',
        summary:
          'An interactive workshop on grassroots civic organizing, understanding local budgets, and running meetings.',
        note: 'RSVP Required',
      },
      {
        id: 'youth-mentorship',
        category: 'program',
        format: 'Youth Outreach',
        startsAt: '2026-10-26T15:00:00Z',
        title: 'Youth Mentorship Initiative',
        location: 'East River Community Hub',
        summary:
          'Informational session on local youth civics, volunteer service hour credits, and mentorship.',
        note: 'Ages 14-22',
      },
      {
        id: 'zoning-hearing',
        category: 'government',
        format: 'Public Hearing',
        startsAt: '2026-10-28T18:30:00Z',
        title: 'Zoning Board Public Hearing',
        location: 'City Hall, Council Chambers',
        summary: 'Comment on proposed zoning changes for the riverfront mixed-use district.',
        note: 'Public Comment Open',
      },
      {
        id: 'park-cleanup',
        category: 'community',
        format: 'Volunteer',
        startsAt: '2026-10-31T09:00:00Z',
        title: 'Riverside Park Cleanup',
        location: 'Riverside Park, North Entrance',
        summary: 'Help clear trails and plant native shrubs with neighbors and parks staff.',
        note: 'Gloves Provided',
      },
      {
        id: 'budget-workshop',
        category: 'government',
        format: 'Workshop',
        startsAt: '2026-11-03T18:00:00Z',
        title: 'Participatory Budget Workshop',
        location: 'Ward 2 Field Office',
        summary: 'Propose and vote on neighborhood projects funded by the participatory budget.',
        note: 'Residents Only',
      },
      {
        id: 'block-party',
        category: 'social',
        format: 'Free Entry',
        startsAt: '2026-11-07T16:00:00Z',
        title: 'Fall Harvest Block Party',
        location: 'Elm Street between 3rd & 5th',
        summary: 'Food trucks, live music and local vendors to celebrate the season together.',
        note: 'Family Friendly',
      },
      {
        id: 'interfaith-dinner',
        category: 'religious',
        format: 'Community Meal',
        startsAt: '2026-11-08T18:00:00Z',
        title: 'Interfaith Community Dinner',
        location: 'Grace Fellowship Hall',
        summary: 'A shared meal hosted by local faith communities to welcome new neighbors.',
        note: 'All Welcome',
      },
      {
        id: 'safety-meeting',
        category: 'community',
        format: 'Meeting',
        startsAt: '2026-11-10T18:30:00Z',
        title: 'Neighborhood Safety Meeting',
        location: 'Ward 4 Community Center, Room 2',
        summary: 'Discuss street lighting, traffic calming and safety priorities with district staff.',
        note: 'Open to Public',
      },
      {
        id: 'voter-registration',
        category: 'education',
        format: 'Info Session',
        startsAt: '2026-11-12T12:00:00Z',
        title: 'Voter Registration Clinic',
        location: 'Central Public Library, Lobby',
        summary: 'Check your registration, update your address and learn about upcoming deadlines.',
        note: 'Bring ID',
      },
      {
        id: 'council-session',
        category: 'government',
        format: 'Official Session',
        startsAt: '2026-11-14T17:00:00Z',
        title: 'City Council Regular Session',
        location: 'City Hall, Council Chambers',
        summary: 'Regular council session including public comment on transit and housing items.',
        note: 'Live Streamed',
      },
      {
        id: 'garden-meetup',
        category: 'community',
        format: 'Free Entry',
        startsAt: '2026-11-15T10:00:00Z',
        title: 'Community Garden Meetup',
        location: 'Oak Avenue Community Garden',
        summary: 'Plan next season’s plots and meet the volunteers who keep the garden growing.',
        note: 'Open to Public',
      },
      {
        id: 'trivia-night',
        category: 'social',
        format: 'Fundraiser',
        startsAt: '2026-11-19T19:00:00Z',
        title: 'Civic Trivia Night',
        location: 'Riverside Brewing Co.',
        summary: 'Test your local history knowledge and support the neighborhood library fund.',
        note: 'Ages 21+',
      },
      {
        id: 'food-drive',
        category: 'religious',
        format: 'Volunteer',
        startsAt: '2026-11-21T09:00:00Z',
        title: 'Thanksgiving Food Drive',
        location: 'St. Mark’s Parish Hall',
        summary: 'Sort and pack donated food for families across the district ahead of the holiday.',
        note: 'Volunteers Needed',
      },
      {
        id: 'tenant-rights',
        category: 'education',
        format: 'Workshop',
        startsAt: '2026-11-24T18:00:00Z',
        title: 'Know Your Tenant Rights',
        location: 'East River Community Hub',
        summary: 'Free legal aid workshop on leases, repairs and protections for renters.',
        note: 'RSVP Required',
      },
      {
        id: 'small-business',
        category: 'community',
        format: 'Networking',
        startsAt: '2026-12-02T17:30:00Z',
        title: 'Small Business Roundtable',
        location: 'Main Street Merchants Hall',
        summary: 'Local owners share priorities on permits, parking and commercial corridor plans.',
        note: 'Open to Public',
      },
      {
        id: 'holiday-lights',
        category: 'community',
        format: 'Free Entry',
        startsAt: '2026-12-05T17:00:00Z',
        title: 'Holiday Lights on the Square',
        location: 'Town Square',
        summary: 'Tree lighting, choirs and hot cocoa hosted by the neighborhood association.',
        note: 'Family Friendly',
      },
    ],
  },
  pricing: {
    eyebrow: 'Plans',
    title: 'Civic information stays open. Optional plans add room to save and follow.',
    description: 'The address lookup is free. A plan raises how many places and offices you can keep.',
  },
  contact: {
    eyebrow: 'Contact',
    title: 'Send a message to CivicLink',
    description: 'Questions about the site, a record, or billing come to the CivicLink inbox.',
  },
  mobile: {
    eyebrow: 'Native mobile experience',
    title: 'Your Community, Wherever You Go',
    body: 'Stay connected with your representatives, discover nearby civic events, receive local hearing alerts, and access your offline Civic Card directly from your phone.',
    note: 'Supports iOS 16+ & Android 12+. Fast, lightweight (under 15MB), zero commercial ads.',
  },
  install: {
    eyebrow: 'Use it like an app',
    title: 'Install CivicLink',
    description:
      'Add CivicLink to your phone or computer for one-tap access to your representatives and alerts.',
    button: 'Install CivicLink',
    benefits: [
      'Opens from your home screen like any other app',
      'Push alerts on iPhone once it is installed',
      'No app store download, nothing to update',
    ],
    platforms: [
      {
        id: 'ios',
        title: 'On iPhone or iPad',
        browser: 'Safari',
        steps: [
          'Tap the Share button in the toolbar',
          'Choose Add to Home Screen',
          'Tap Add to finish',
        ],
      },
      {
        id: 'desktop',
        title: 'On Chrome or Edge',
        browser: 'On a computer or Android phone',
        steps: [
          'Click the install icon in the address bar',
          'Or open the browser menu and choose Install CivicLink',
          'Confirm with Install',
        ],
      },
    ],
  },
  faq: {
    title: 'Frequently asked questions',
    prompt: 'Can’t find what you’re looking for?',
    link: 'Contact us',
    items: [
      {
        question: 'What is CivicLink?',
        answer:
          'A nonpartisan platform to find your representatives, understand your districts, and keep a Civic Card for your address.',
      },
      {
        question: 'How do I find my representatives?',
        answer:
          'Enter your address or ZIP code in the search box. We match it to your federal, state, and local districts and show every official who represents you.',
      },
      {
        question: 'What is a Civic Card?',
        answer:
          'Your Civic Card is a personal summary of your representatives, districts, and important contacts in one view. You can share it or save it to your phone.',
      },
      {
        question: 'Is it free?',
        answer: 'Looking up an address is free. An optional plan raises how many places and offices you can save.',
      },
      {
        question: 'Where does the information come from?',
        answer:
          'From official public records, city charters, and legislative rosters. Every record shows its source agency and when it was last updated.',
      },
    ],
  },
  finalCta: {
    title: 'Your community begins with an',
    accent: 'Address.',
    body: 'Start with your address – it takes less than a minute.',
    button: 'Find My Civic Card',
    href: '/#start-here',
  },
};
