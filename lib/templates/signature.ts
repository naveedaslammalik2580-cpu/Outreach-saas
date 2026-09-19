/**
 * DEPRECATED (Phase 2b). The template-level signature rules.
 *
 * Still imported by `lib/api/validation.ts` and `lib/server/templateSignature.ts`,
 * which continue to accept and validate `signatureMode`/`signatureId` on the
 * template API so existing rows and older clients keep working. Nothing reads
 * these columns when sending: `lib/server/signatureResolution.ts` consults the
 * sender account and then the brand default instead.
 */
import { z } from 'zod'

export const templateSignatureModeSchema = z.enum(['NONE', 'BRAND_DEFAULT', 'SPECIFIC'])
export type TemplateSignatureMode = z.infer<typeof templateSignatureModeSchema>
export type TemplateSignatureConfig = { signatureMode: TemplateSignatureMode; signatureId: string | null }

export function validTemplateSignature(config: { signatureMode?: string; signatureId?: string | null }): boolean {
  return config.signatureMode === 'SPECIFIC'
    ? Boolean(config.signatureId)
    : (config.signatureMode === 'NONE' || config.signatureMode === 'BRAND_DEFAULT') && config.signatureId == null
}

export const templateSignatureError = 'Choose a specific signature, or leave signatureId empty for No Signature / Brand Default.'

/** Brand changes always discard the prior selection, including its id. */
export const brandDefaultSignature: TemplateSignatureConfig = { signatureMode: 'BRAND_DEFAULT', signatureId: null }
