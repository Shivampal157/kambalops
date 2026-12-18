/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      colors: {
        midnight: {
          950: '#070C17',
          900: '#0C1424',
          800: '#131F36',
          700: '#1E2E4A',
        },
        hearth: {
          400: '#FBBF24',
          500: '#F59E0B',
          600: '#D97706',
        },
        frost: {
          300: '#7DD3FC',
          400: '#38BDF8',
          500: '#0EA5E9',
        },
      },
    },
  },
  plugins: [],
};
