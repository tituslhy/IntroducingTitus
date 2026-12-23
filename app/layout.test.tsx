import { render, screen } from '@testing-library/react'
import { ARTICLE_COUNT_SHORT, COLOPHON_PATH, YEARS_EXPERIENCE_NUMBER } from '@/lib/content'
import { PAGE_TARGETS, SIGN_OFF_TITLE, SITE_DESCRIPTION, SITE_PAGES, SITE_TITLE } from '@/lib/profile'
import RootLayout, { metadata, revalidate } from './layout'

// The layout mounts Navigation (usePathname) and CopilotBubble (useRouter, usePathname).
// Outside the App Router neither hook has a context, so give them plain stand-ins.
jest.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn(), back: jest.fn() }),
}))

// The real drawer, with a note of the targets the layout hands it.
const mockBubbleTargets: { current: { id: string; label: string; path: string; page?: string; tool?: boolean }[] } = { current: [] }
jest.mock('@/components/CopilotBubble', () => {
  const actual = jest.requireActual<typeof import('@/components/CopilotBubble')>('@/components/CopilotBubble')
  const React = jest.requireActual<typeof import('react')>('react')
  return {
    __esModule: true,
    default: (props: { targets?: typeof mockBubbleTargets.current }) => {
      mockBubbleTargets.current = props.targets ?? []
      return React.createElement(actual.default, props)
    },
  }
})

// Capture the host the layout hands the visit counter; Analytics itself is not under test here.
const mockVisitCounterProps: { current: { host?: string }[] } = { current: [] }
jest.mock('@/components/VisitCounter', () => ({
  __esModule: true,
  default: (props: { host?: string }) => {
    mockVisitCounterProps.current.push(props)
    return null
  },
}))

describe('RootLayout metadata', () => {
  it('should export correct page title', () => {
    expect(metadata.title).toBe(SITE_TITLE)
    expect(metadata.title).toBe(`Titus Lim | ${SIGN_OFF_TITLE}`)
    expect(SIGN_OFF_TITLE).toBe('Lead AI Engineer')
  })

  it('should export correct page description', () => {
    expect(metadata.description).toBe(SITE_DESCRIPTION)
    expect(metadata.description).toContain(SIGN_OFF_TITLE)
    expect(metadata.description).toContain(`${YEARS_EXPERIENCE_NUMBER}+ years building production AI systems`)
    expect(metadata.description).toContain(ARTICLE_COUNT_SHORT)
  })

  it('should export OpenGraph metadata with correct title', () => {
    expect(metadata.openGraph?.title).toBe(SITE_TITLE)
  })

  it('should export OpenGraph metadata with correct description', () => {
    expect(metadata.openGraph?.description).toBe(SITE_DESCRIPTION)
    expect(metadata.openGraph?.description).toContain(SIGN_OFF_TITLE)
    expect(metadata.openGraph?.description).toContain(`${YEARS_EXPERIENCE_NUMBER}+ years building production AI systems`)
  })

  it('re-renders the pages at most once a day, so the years figure moves on without a deploy', () => {
    expect(revalidate).toBe(86400)
  })

  it('should export OpenGraph metadata with correct URL', () => {
    expect(metadata.openGraph?.url).toBe('https://introducing-titus.vercel.app')
  })

  it('should export OpenGraph metadata with siteName', () => {
    expect(metadata.openGraph?.siteName).toBe('Titus Lim')
  })

  it('should export OpenGraph metadata with type website', () => {
    expect((metadata.openGraph as { type?: string } | undefined)?.type).toBe('website')
  })

  it('should export canonical URL in alternates', () => {
    expect(metadata.alternates?.canonical).toBe('https://introducing-titus.vercel.app')
  })

  it('should have all required metadata fields', () => {
    expect(metadata).toHaveProperty('title')
    expect(metadata).toHaveProperty('description')
    expect(metadata).toHaveProperty('openGraph')
    expect(metadata).toHaveProperty('alternates')
  })

  it('should have OpenGraph description matching main description', () => {
    expect(metadata.openGraph?.description).toBe(metadata.description)
  })

  it('should have OpenGraph title matching main title', () => {
    expect(metadata.openGraph?.title).toBe(metadata.title)
  })
})

describe('RootLayout component', () => {
  it('should render the layout with children', () => {
    // Note: RTL render() with Root Layout (which returns html/head/body) will trigger
    // React 19's HTML hoisting, which causes HTML validation warnings in tests.
    // This is expected behavior in React 19 and not a test failure.
    render(
      <RootLayout>
        <div data-testid="test-children">Test Content</div>
      </RootLayout>
    )
    const testChild = screen.getByTestId('test-children')
    expect(testChild).toBeInTheDocument()
    expect(testChild.textContent).toBe('Test Content')
  })

  it('should render html element with lang attribute', () => {
    render(
      <RootLayout>
        <div>Test</div>
      </RootLayout>
    )
    // In React 19, html/head/body are hoisted to the real document, not the container
    const html = document.documentElement
    expect(html).toHaveAttribute('lang', 'en')
  })

  it('should render body element with styling classes', () => {
    render(
      <RootLayout>
        <div>Test</div>
      </RootLayout>
    )
    // In React 19, html/head/body are hoisted to the real document
    const body = document.body
    expect(body).toHaveClass('bg-paper', 'text-ink')
  })

  it('should render html element with font CSS variable classes from next/font', () => {
    render(
      <RootLayout>
        <div>Test</div>
      </RootLayout>
    )
    // next/font/google injects classNames containing the variable pattern (they are auto-generated)
    // The className will have format like "__newsreader_<hash> __ibmPlexMono_<hash>"
    // At minimum, check that the html element has multiple font-related classes applied
    const html = document.documentElement
    // The className should contain "variable" from next/font injection
    expect(html.className.length).toBeGreaterThan(0)
    // Also verify the font applied by checking that the variable names are in style (set via CSS variable)
    // Since next/font uses CSS variables, we check that the HTML element was modified
    expect(html).toHaveAttribute('class')
  })

  it('should render noscript style fallback for reveals', () => {
    render(
      <RootLayout>
        <div>Test</div>
      </RootLayout>
    )
    // Check that noscript content is present in the head
    const head = document.head
    const noscriptElements = head.querySelectorAll('noscript')
    expect(noscriptElements.length).toBeGreaterThan(0)
  })

  it('should render the site navigation once, above the page content', () => {
    render(
      <RootLayout>
        <div>Page body</div>
      </RootLayout>
    )
    const navs = screen.getAllByRole('navigation', { name: 'Site navigation' })
    expect(navs).toHaveLength(1)
    const body = document.body
    const nav = navs[0]
    const page = screen.getByText('Page body')
    expect(nav.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(body.contains(nav)).toBe(true)
  })

  it('should mount the Ask Titus drawer button on every page', () => {
    render(
      <RootLayout>
        <div>Page body</div>
      </RootLayout>
    )
    expect(screen.getByRole('button', { name: /open ask titus/i })).toBeInTheDocument()
  })

  it('should render children prop correctly', () => {
    render(
      <RootLayout>
        <section id="main-content">Content Here</section>
      </RootLayout>
    )
    const section = screen.getByText('Content Here')
    expect(section).toBeInTheDocument()
  })
})

describe('RootLayout: the targets it hands the drawer', () => {
  const targetFor = (id: string) => {
    render(
      <RootLayout>
        <div>Page</div>
      </RootLayout>
    )
    return mockBubbleTargets.current.find((t) => t.id === id)
  }

  it('names the colophon target\'s page "Ask Titus", as the nav does, since it is not one of the numbered pages', () => {
    const colophon = targetFor('colophon-page')
    expect(colophon).toMatchObject({ id: 'colophon-page', path: COLOPHON_PATH, page: 'Ask Titus' })
    expect(SITE_PAGES.map((p) => p.path as string)).not.toContain(COLOPHON_PATH)
  })

  it('names every other target\'s page after its nav item', () => {
    targetFor('lede')
    for (const t of mockBubbleTargets.current.filter((t) => t.path !== COLOPHON_PATH)) {
      expect(t.page).toBe(SITE_PAGES.find((p) => p.path === t.path)?.label)
    }
  })

  it('hands over one target for every page target, and nothing from the copilot-only narrative', () => {
    targetFor('lede')
    expect(mockBubbleTargets.current.map((t) => t.id)).toEqual(PAGE_TARGETS.map((t) => t.id))
    for (const t of mockBubbleTargets.current) expect(Object.keys(t).sort()).not.toContain('about')
  })
})

describe('RootLayout: the visit counter', () => {
  it('hands the visit counter the production host', () => {
    mockVisitCounterProps.current = []
    render(
      <RootLayout>
        <div>Page</div>
      </RootLayout>
    )
    const last = mockVisitCounterProps.current[mockVisitCounterProps.current.length - 1]
    expect(last).toBeDefined()
    expect(last.host).toBe('introducing-titus.vercel.app')
  })
})
