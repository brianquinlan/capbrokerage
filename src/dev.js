// `npm run dev`: local demo with sample data in memory, made-up prices and a
// "sign in as..." picker instead of Google. Nothing is saved.
// Set QUOTES=yahoo to use real prices with the sample data.
process.env.STORE ??= 'memory';
process.env.QUOTES ??= 'mock';
process.env.DEV_LOGIN ??= '1';
process.env.ADMIN_EMAILS ??= 'parent@example.com';

const { start } = await import('./server.js');
start();
