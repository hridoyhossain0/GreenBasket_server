import { MongoClient } from 'mongodb';
import { MONGODB_DB_NAME, MONGODB_URI, getRequiredEnv } from './env.js';
const mongoUri = getRequiredEnv('MONGODB_URI', MONGODB_URI());
export const mongoClient = new MongoClient(mongoUri);
export async function connectToMongoDB() {
    await mongoClient.connect();
    console.log('You successfully connected to MongoDB!');
    return mongoClient;
}
const db = mongoClient.db(MONGODB_DB_NAME());
export default db;
export async function disconnectFromMongoDB() {
    await mongoClient.close();
}
