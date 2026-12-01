import '@fontsource-variable/outfit';
import '@fontsource-variable/orbitron';
import './globals.css';

export const metadata = {
  title: 'LuckySpin – Number Prediction Game',
  description: 'A points-only number prediction game simulation. No real money.',
};

export const viewport = {
  themeColor: '#070a14',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
