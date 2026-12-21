import { storesCollection, type NewStoreDocument, type Store } from './stores.model.ts';

const allStoresService = async(): Promise<Store[]> => {
    const cursor = storesCollection.find();
    const result =  await cursor.toArray();
    return result;
}

const createStoreService = async (payload: NewStoreDocument): Promise<Store> => {
    const result = await storesCollection.insertOne(payload as Store);
    return {
        _id : result.insertedId,
        ...payload,
    }

}

export default {
    allStoresService,
    createStoreService
}