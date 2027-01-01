/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/**/*.{html,ts,js}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"DM Sans"', 'system-ui', 'Arial', 'Helvetica', 'sans-serif'],
        mono: ['"DM Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      colors: {
        acc: '#5145cd',
        'acc-hover': '#4438b8',
        'acc-muted': '#9a92e2',
        'acc-faint': 'rgba(81, 69, 205, 0.06)',
        'acc-soft': 'rgba(81, 69, 205, 0.12)',
        'acc-line': 'rgba(81, 69, 205, 0.34)',
        'gray-light': '#f9fafb',
        'gray-border': '#e5e7eb',
        'gray-text': '#6b7280',
      },
    },
  },
  plugins: [],
};

