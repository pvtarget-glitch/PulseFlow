// Executed by mongosh only when initializing a new Mongo volume.
const database = db.getSiblingDB('pulseflow');
database.createUser({
  user: 'pulseflow-app',
  pwd: process.env.MONGO_APP_PASSWORD,
  roles: [{ role: 'readWrite', db: 'pulseflow' }],
});
