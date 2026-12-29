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
        z.object({ code: line(20), title: line(80), detail: line(120) }).strict(),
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
        hint: z.string().trim().max(240),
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
    glance: z
      .object({
        eyebrow: line(80),
        title: line(160),
        subtitle: line(200),
        note: copy(500),
        button: line(60),
      })
      .strict()
      .optional(),
    pricing: z
      .object({
        eyebrow: line(80),
        title: line(240),
        description: copy(400),
        price: line(20).optional(),
        priceNote: line(160).optional(),
        button: line(60).optional(),
        image: picture.optional(),
      })
      .strict(),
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
        tagline: line(120).optional(),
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
    eyebrow: 'Your community. Your government. Your connection.',
    title: 'Know Who Represents You.',
    accent: 'Know Who Can Help',
    subtitle: 'You.',
    searchPlaceholder: 'Enter your address or ZIP code',
    searchHint: 'Your location is used only to identify relevant civic jurisdictions.',
    searchButton: 'Find My Civic Card',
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
    { code: 'US', title: 'Jordan Ellis', detail: 'U.S. Senator' },
    { code: 'ST', title: 'Maria Alvarez', detail: 'Governor' },
    { code: 'CO', title: 'Samuel Okafor', detail: 'County Executive' },
    { code: 'LC', title: 'Grace Lin', detail: 'Mayor' },
  ],
  featuresTitle: 'Why CivicLink',
  features: [
    {
      title: 'Trusted Information',
      description: 'Information sourced from official public records.',
    },
    {
      title: 'Personalized to You',
      description: 'Your representatives, resources and community.',
    },
    {
      title: 'Your Privacy Matters',
      description: 'Designed to respect your personal information.',
    },
    {
      title: 'Built for Everyone',
      description: 'Independent, nonpartisan and inclusive.',
    },
  ],
  howItWorks: {
    eyebrow: 'How it works',
    title: 'One Address. Endless Connections.',
    steps: [
      {
        title: 'Find Your Community',
        description: 'Enter your address to discover your government jurisdictions.',
      },
      {
        title: 'Meet Your Representatives',
        description: 'Discover who represents you, what they do and how their offices can help.',
      },
      {
        title: 'Stay Connected',
        description: 'Access resources, discover events and follow updates that matter to you.',
      },
    ],
  },
  startHere: {
    eyebrow: 'Start here',
    title: 'Who Represents You?',
    description:
      'Your Civic Card brings every level of your government together. Each official has a Civic Card of their own.',
    placeholder: 'Enter your address or ZIP code',
    hint: '',
    button: 'Find My Civic Card',
  },
  trust: {
    eyebrow: 'Our commitments',
    title: 'Built on Trust. Designed for Everyone.',
    description: 'Four simple commitments behind every record on CivicLink.',
    report: 'See something wrong? Help us fix it immediately.',
    reportButton: 'Report a correction',
    principles: [
      {
        title: 'Nonpartisan information',
        description: 'Every official is shown the same way, whatever their party.',
      },
      {
        title: 'Transparent sources',
        description: 'Every record shows where it came from and when it was updated.',
      },
      {
        title: 'Privacy-conscious design',
        description: 'Your address is used only to find your jurisdictions.',
      },
      {
        title: 'Ongoing accuracy reviews',
        description: 'Records are checked and corrected on an ongoing basis.',
      },
    ],
  },
  tools: {
    eyebrow: 'Everything in one place',
    title: 'Your Civic World. All in One Place.',
    description: 'Everything CivicLink offers, in a few simple tools.',
    items: [
      {
        title: 'My Representatives',
        description: 'Know who represents you.',
        href: '/me/government',
        linkLabel: 'Explore',
      },
      {
        title: 'My Civic Card',
        description: 'Your personalized civic profile.',
        href: '/me/card',
        linkLabel: 'Explore',
      },
      {
        title: 'Who Can Help Me?',
        description: 'Find the right office or resource.',
        href: '/me/services',
        linkLabel: 'Explore',
      },
      {
        title: 'Community Hub',
        description: 'Discover local events and programs.',
        href: '/me/community',
        linkLabel: 'Explore',
      },
      {
        title: 'Explore My Districts',
        description: 'Understand your government boundaries.',
        href: '/me/map',
        linkLabel: 'Explore',
      },
      {
        title: 'Stay Informed',
        description: 'Follow updates that matter to you.',
        href: '/me/notifications',
        linkLabel: 'Explore',
      },
    ],
  },
  events: {
    eyebrow: 'Community Hub',
    title: 'Happening Near You',
    description: 'Town halls, volunteer days, workshops and programs in your community.',
    button: 'Explore the Community Hub',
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
  glance: {
    eyebrow: 'USA at a Glance',
    title: 'USA at a Glance',
    subtitle: 'One Nation. Every Level of Government.',
    note: 'These connections show how government is organized and where to find each level — not a chain of command. Each official answers to their own voters and laws.',
    button: 'Explore America’s Government',
  },
  pricing: {
    eyebrow: 'Free for everyone',
    title: 'Civic Information Belongs to Everyone.',
    description: 'Discover your representatives, explore public resources and connect with your community.',
    price: '$0',
    priceNote: 'Free access to essential resident features',
    button: 'Create My Free Civic Card',
  },
  contact: {
    eyebrow: 'Contact',
    title: 'Send a message to CivicLink',
    description: 'Questions about the site, a record, or billing come to the CivicLink inbox.',
  },
  mobile: {
    eyebrow: 'Installable web app',
    title: 'Your Community. In Your Pocket.',
    body: 'Your representatives, government resources, local events and important updates — wherever life takes you.',
    note: 'Works on iPhone, Android and desktop. No app store needed, and zero commercial ads.',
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
        steps: ['Tap the Share button in the toolbar', 'Choose Add to Home Screen', 'Tap Add to finish'],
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
          'CivicLink is an independent, nonpartisan platform that shows you who represents you, which offices can help, and what is happening in your community — all from one address.',
      },
      {
        question: 'Who is CivicLink for?',
        answer:
          'Everyone. Residents, families, students, newcomers, community groups and anyone who wants to understand their government and get involved locally.',
      },
      {
        question: 'How do I find my representatives?',
        answer:
          'Enter your address or ZIP code. We match it to your federal, state, county, city, school and special districts and show the officials and offices for each level.',
      },
      {
        question: 'What is a Civic Card?',
        answer:
          'Your Civic Card is a personal overview of your jurisdictions, representatives and important contacts in one place. It is not a government-issued ID.',
      },
      {
        question: 'Is CivicLink free?',
        answer: 'Yes. Looking up your address and creating your Civic Card are free for every resident.',
      },
      {
        question: 'What happens to my address?',
        answer:
          'Your address is used only to find the jurisdictions that serve you. It never appears in a Civic Card link, and we do not sell your information.',
      },
      {
        question: 'Where does the information come from?',
        answer:
          'From official public records, government websites and legislative rosters. Every record shows its source and when it was last updated.',
      },
      {
        question: 'What if something is wrong?',
        answer:
          'Use Report a correction on any record. Our team reviews every report and updates the record when it is confirmed.',
      },
    ],
  },
  about: {
    eyebrow: 'About Us',
    title: 'Bringing Government Closer to People.',
    tagline: 'Informed People. Connected Communities.',
    paragraphs: [
      'Understanding your government shouldn’t be complicated.',
      'CivicLink brings representatives, public resources and community opportunities together in one accessible, nonpartisan platform.',
      'Our mission is simple: to make civic information easier to discover, understand and use — for everyone.',
    ],
    link: 'Learn more about us',
    values: [
      {
        title: '1. Accessible',
        description: 'Clear, plain-language information for everyone.',
      },
      {
        title: '2. Transparent',
        description: 'Every record shows where it comes from.',
      },
      {
        title: '3. Community-centered',
        description: 'Built to help neighbors take part.',
      },
    ],
  },
  finalCta: {
    title: 'Your Government. Your Community.',
    accent: 'Your Connection.',
    body: 'Discover the people, resources and opportunities around you.',
    button: 'Find My Civic Card',
    href: '/#start-here',
  },
};
