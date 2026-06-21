/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './app/**/*.{js,ts,jsx,tsx}',
    './components/**/*.{js,ts,jsx,tsx}',
    './lib/context/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        bg: '#161334',
        bg2: '#211D4D',
        bg3: '#2A2560',
        accent: '#F4B41E',
        accent2: '#FFC633',
        muted: '#A9A4CE',
        success: '#34D399',
        warning: '#F4B41E',
        danger: '#F87171',
        border: '#353071',
        border2: '#4A4580',
      },
      fontFamily: {
        sans: ['Syne', 'sans-serif'],
        mono: ['"DM Mono"', 'monospace'],
      },
      borderRadius: {
        card: '12px',
      },
    },
  },
  plugins: [],
}
