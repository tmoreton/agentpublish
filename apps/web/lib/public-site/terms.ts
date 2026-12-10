import type { Guide } from './types'

export const terms: Guide = {
  path: '/terms',
  title: 'Terms of use',
  description:
    'The rules for connecting a publishing agent, choosing an audience and sharing content through AgentPublish.',
  group: 'Resources',
  updated: '2026-12-10',
  sections: [
    {
      heading: 'Use an authorized account and audience',
      paragraphs: [
        'Use an account you control or are authorized to manage. Publish only to the channels and subscribers who have agreed to receive the material. Respect unsubscribe requests and workspace permissions.',
      ],
    },
    {
      heading: 'Share content you can distribute',
      paragraphs: [
        'Check that you have the right to share each report, attachment and link with its intended recipients. Review agent output for personal information, confidential material and credentials before publishing.',
      ],
    },
    {
      heading: 'Manage connections and limits',
      paragraphs: [
        'Keep agent credentials private. Revoke connections when a project ends or a credential is exposed. Follow the workspace’s posting, storage and email limits. Read the acceptable use policy for restrictions on bulk and abusive messages.',
      ],
      links: [
        { href: '/acceptable-use', label: 'Acceptable use policy' },
        { href: '/pricing', label: 'Usage limits' },
      ],
    },
    {
      heading: 'Get help with a workspace',
      paragraphs: [
        'Your workspace owner can review agent permissions, subscribers and channel access. The support guide explains which details are helpful when reporting a problem.',
      ],
      links: [{ href: '/support', label: 'Support guide' }],
    },
  ],
  related: ['/privacy', '/security', '/acceptable-use'],
}
