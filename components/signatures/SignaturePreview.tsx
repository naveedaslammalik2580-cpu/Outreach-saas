import { isSignatureUrl, signaturePreviewUrl, type SignatureSummary } from '@/lib/signatures/validation'

/** Signature only: no template interpolation or outgoing email rendering. */
export function SignaturePreview({ signature }: { signature: SignatureSummary }) {
  const image = (
    // Preserve the original uploaded banner, including its proportions.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={signaturePreviewUrl(signature.bannerImageUrl)} alt={signature.bannerAltText} className="max-w-full max-h-64 object-contain" />
  )
  return <div className="space-y-3">
    <p className="text-sm font-medium text-ink break-words">{signature.name}</p>
    {signature.bannerLink && isSignatureUrl(signature.bannerLink) ? <>
      <a href={signature.bannerLink} target="_blank" rel="noopener noreferrer">{image}</a>
      <p className="text-xs text-muted break-all">Whole banner link: <a className="text-accent underline" href={signature.bannerLink} target="_blank" rel="noopener noreferrer">{signature.bannerLink}</a></p>
    </> : image}
    {signature.showSocialLinks && <div className="flex flex-wrap gap-3 text-sm">
      {([['websiteUrl', 'Website'], ['linkedinUrl', 'LinkedIn'], ['facebookUrl', 'Facebook'], ['instagramUrl', 'Instagram'], ['xUrl', 'X']] as const).map(([key, label]) => {
        const url = signature[key]
        return url && isSignatureUrl(url) ? <a key={key} href={url} target="_blank" rel="noopener noreferrer" className="text-accent underline">{label}</a> : null
      })}
    </div>}
  </div>
}
