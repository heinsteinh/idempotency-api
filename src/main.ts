import { env } from './config/env.js';
import { createApp } from './app.js';

async function main() {
  const app = await createApp();
  const port = env.PORT || 3000;

  app.listen({ port }, err => {
    if (err) {
      console.error('Error starting server:', err);
      process.exit(1);
    }
    console.log(`Server is running on http://localhost:${port}`);
  });
}

main().catch(err => {
  console.error('Error initializing app:', err);
  process.exit(1);
});
