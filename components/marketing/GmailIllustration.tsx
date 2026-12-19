/**
 * Hard-coded inline SVG illustration for the Gmail section.
 * No external image file and no base64 data URI — the artwork lives in code,
 * so it pushes with the normal text snapshot and stays sharp at any size.
 */
export function GmailIllustration() {
  return (
    <svg
      viewBox="0 0 720 300"
      role="img"
      aria-label="Email outreach illustration with envelopes, dashboard and reply checkmark"
      style={{ display: 'block', width: '100%', height: 'auto' }}
    >
      <defs>
        <linearGradient id="gi-violet" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7C3AED" />
          <stop offset="1" stopColor="#6D28D9" />
        </linearGradient>
        <linearGradient id="gi-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FBBF24" />
          <stop offset="1" stopColor="#F59E0B" />
        </linearGradient>
        <linearGradient id="gi-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F5F3FF" />
          <stop offset="1" stopColor="#FFFBEB" />
        </linearGradient>
      </defs>

      <rect width="720" height="300" fill="url(#gi-bg)" />
      <ellipse cx="150" cy="215" rx="190" ry="70" fill="#EDE9FE" opacity="0.7" />
      <ellipse cx="575" cy="200" rx="180" ry="72" fill="#EDE9FE" opacity="0.65" />
      <circle cx="360" cy="118" r="96" fill="none" stroke="#DDD6FE" strokeWidth="14" opacity="0.45" />

      {/* faint background details */}
      <g stroke="#C4B5FD" strokeWidth="2" fill="#EDE9FE" opacity="0.8">
        <path d="M92 96h44V72h34" fill="none" />
        <rect x="84" y="90" width="15" height="15" rx="3" />
        <rect x="130" y="90" width="15" height="15" rx="3" />
        <rect x="163" y="64" width="15" height="15" rx="3" />
      </g>
      <g opacity="0.75">
        <rect x="556" y="52" width="104" height="62" rx="9" fill="#fff" />
        <circle cx="574" cy="70" r="4" fill="#F4B41E" />
        <rect x="586" y="67" width="56" height="6" rx="3" fill="#E2E8F0" />
        <path d="M570 88l4 4 7-8" stroke="#A78BFA" strokeWidth="3" fill="none" strokeLinecap="round" />
        <rect x="586" y="85" width="48" height="6" rx="3" fill="#E2E8F0" />
        <path d="M570 102l4 4 7-8" stroke="#A78BFA" strokeWidth="3" fill="none" strokeLinecap="round" />
        <rect x="586" y="99" width="40" height="6" rx="3" fill="#E2E8F0" />
      </g>
      <g opacity="0.7">
        <rect x="58" y="202" width="96" height="58" rx="9" fill="#fff" />
        <circle cx="80" cy="222" r="8" fill="none" stroke="#C4B5FD" strokeWidth="3" />
        <rect x="96" y="216" width="42" height="6" rx="3" fill="#E2E8F0" />
        <rect x="72" y="238" width="66" height="6" rx="3" fill="#E2E8F0" />
      </g>

      {/* dotted paths */}
      <path d="M168 168 C 205 168, 196 228, 238 228" fill="none" stroke="#F59E0B" strokeWidth="3.5" strokeLinecap="round" strokeDasharray="0.1 9" />
      <path d="M486 232 C 520 232, 512 176, 548 168" fill="none" stroke="#7C3AED" strokeWidth="3.5" strokeLinecap="round" strokeDasharray="0.1 9" />

      {/* left violet envelope */}
      <g>
        <rect x="78" y="132" width="92" height="66" rx="11" fill="url(#gi-violet)" />
        <path d="M88 144 L124 172 L160 144" fill="none" stroke="#fff" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* clock */}
      <g>
        <rect x="222" y="104" width="16" height="9" rx="4" fill="#F59E0B" />
        <circle cx="230" cy="140" r="29" fill="#FEF3C7" stroke="#6D28D9" strokeWidth="7" />
        <path d="M230 126v15l11 8" fill="none" stroke="#D97706" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* @ badge */}
      <g>
        <circle cx="238" cy="228" r="24" fill="url(#gi-gold)" stroke="#fff" strokeWidth="5" />
        <text x="238" y="237" textAnchor="middle" fontSize="24" fontWeight="800" fill="#fff" fontFamily="Inter, system-ui, sans-serif">@</text>
      </g>

      {/* center dashboard window */}
      <g>
        <rect x="262" y="128" width="220" height="132" rx="14" fill="#fff" stroke="#E2E8F0" />
        <path d="M262 142a14 14 0 0 1 14-14h192a14 14 0 0 1 14 14v14H262z" fill="url(#gi-violet)" />
        <circle cx="282" cy="142" r="5" fill="#F4B41E" />
        <circle cx="300" cy="142" r="5" fill="#F87171" />
        <circle cx="318" cy="142" r="5" fill="#A78BFA" />
        <rect x="426" y="135" width="38" height="13" rx="6.5" fill="#fff" opacity="0.9" />
        {/* envelope tile */}
        <rect x="278" y="170" width="58" height="52" rx="10" fill="url(#gi-violet)" />
        <path d="M286 182 L307 198 L328 182" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="324" cy="213" r="7" fill="#fff" opacity="0.9" />
        {/* contact card */}
        <rect x="346" y="170" width="58" height="74" rx="9" fill="#F8FAFC" stroke="#E2E8F0" />
        <rect x="354" y="179" width="24" height="5" rx="2.5" fill="#7C3AED" />
        <circle cx="362" cy="200" r="8" fill="#C4B5FD" />
        <rect x="374" y="194" width="22" height="5" rx="2.5" fill="#E2E8F0" />
        <rect x="374" y="203" width="17" height="5" rx="2.5" fill="#E2E8F0" />
        <rect x="354" y="218" width="42" height="5" rx="2.5" fill="#E2E8F0" />
        <rect x="354" y="229" width="34" height="5" rx="2.5" fill="#E2E8F0" />
        {/* chart card */}
        <rect x="414" y="170" width="54" height="74" rx="9" fill="#F8FAFC" stroke="#E2E8F0" />
        <rect x="422" y="179" width="30" height="5" rx="2.5" fill="#E2E8F0" />
        <path d="M422 232 L434 218 L444 224 L458 204" fill="none" stroke="#7C3AED" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="458" cy="204" r="4" fill="#F59E0B" />
        <circle cx="286" cy="240" r="4" fill="#E2E8F0" />
        <circle cx="302" cy="240" r="4" fill="#C4B5FD" />
        <circle cx="318" cy="240" r="4" fill="#E2E8F0" />
        <path d="M330 240l4 4 7-8" stroke="#7C3AED" strokeWidth="3" fill="none" strokeLinecap="round" />
      </g>

      {/* green tick badge */}
      <g>
        <circle cx="510" cy="216" r="25" fill="#059669" stroke="#fff" strokeWidth="5" />
        <path d="M498 216l9 9 16-18" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* right gold open envelope with check letter */}
      <g>
        <rect x="566" y="118" width="82" height="58" rx="8" fill="#fff" stroke="#E2E8F0" />
        <path d="M592 150l12 12 22-26" fill="none" stroke="#7C3AED" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M548 150 L607 188 L666 150 L666 208 a10 10 0 0 1-10 10 H558 a10 10 0 0 1-10-10z" fill="url(#gi-gold)" />
        <path d="M548 150 L607 190 L666 150 L640 150 L607 172 L574 150z" fill="#F59E0B" opacity="0.55" />
      </g>
    </svg>
  )
}
