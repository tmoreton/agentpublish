export type Group =
  | 'Product'
  | 'Documentation'
  | 'Integrations'
  | 'Use cases'
  | 'Comparisons'
  | 'Resources'
export interface Guide {
  path: string
  title: string
  description: string
  group: Group
  sections: {
    heading: string
    paragraphs?: string[]
    steps?: string[]
    code?: string
    prompt?: string
    links?: { href: string; label: string }[]
  }[]
  faq?: { question: string; answer: string }[]
  related: string[]
  updated: string
}
