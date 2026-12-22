const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function getPublishedWebsiteUrl(hostname: string, configuredUrl?: string): string {
  if (localHosts.has(hostname.toLowerCase())) return 'http://localhost:4340/'
  if (!configuredUrl?.trim()) throw new Error('VITE_PUBLIC_WEBSITE_URL must be configured for production')
  const url = new URL(configuredUrl)
  if (url.protocol !== 'https:' || localHosts.has(url.hostname.toLowerCase()) || url.username || url.password || url.search || url.hash)
    throw new Error('VITE_PUBLIC_WEBSITE_URL must be a public HTTPS origin')
  return `${url.origin}/`
}
