import { MongoClient } from 'mongodb';
import 'dotenv/config';

const mongoUri = process.env.MONGODB_URI;

if (!mongoUri) {
  throw new Error('MONGODB_URI is required.');
}

export const mongoClient = new MongoClient(mongoUri);

export async function connectToMongoDB() {
  await mongoClient.connect();
  console.log('You successfully connected to MongoDB!');
  return mongoClient;
}

const db = mongoClient.db(process.env.MONGODB_DB_NAME || 'GreenBasket');

export default db;

export async function disconnectFromMongoDB() {
  await mongoClient.close();
}
