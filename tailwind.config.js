/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Identidade da Pasto Verde (CLAUDE.md, seção Design).
      colors: {
        bg: '#F7F6F2',
        card: '#FFFFFF',
        line: '#E2DED2',
        line2: '#A9B0A5',
        text: '#1F2E25',
        muted: '#5C6B61',
        brand: '#2F4538',
        // Texto sobre o verde da marca (e sobre o alerta e o azul cheios).
        onbrand: '#F7F6F2',
        // Só em filete, no mapa e em texto sobre o verde: no creme não tem contraste.
        gold: '#C8A951',
        warn: '#B04A0E',
        unk: '#7C867E',
        ramp: { 1: '#DFE9DB', 2: '#AECBAC', 3: '#6F9F79', 4: '#4F7A5E' },
        proj: '#2F6AB0',
      },
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'],
        display: ['"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'],
        // Georgia é a dos relatórios; o Android não tem, e a Gelasio, no pacote, ocupa a mesma medida.
        title: ['Georgia', '"Gelasio Variable"', 'serif'],
      },
      screens: {
        // Mesmo corte do simulador: até 900 px é celular (navegação embaixo).
        desk: '901px',
      },
      borderRadius: {
        card: '20px',
      },
    },
  },
  plugins: [],
};
