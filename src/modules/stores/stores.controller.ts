import type { Request, Response } from "express";
import storesService from './stores.service.ts';
import type { Store, StoreStatus } from "./stores.model.ts";
import { ObjectId } from "mongodb";

const getAllStores = async(req: Request, res: Response) => {   
    const stores = await storesService.allStoresService();
    res.send({stores})
}

type CreateStoreBody = Omit<
  Store,
  '_id' | 'managerId' | 'status' | 'createdAt' | 'updatedAt'
> & {
  managerId: string;
  status?: StoreStatus;
};

type NewStoreDocument = Omit<Store, '_id'>;



const postStores = async(req: Request<{}, {}, CreateStoreBody>, res: Response) => {
    const {  
        name,
        slug,
        description,
        address,
        contactNumber,
        managerId,
        status = "ACTIVE"
    } = req.body;

    const now = new Date();
    const newStore: NewStoreDocument = {
      name,
      slug,
      description,
      address,
      contactNumber,
      managerId: new ObjectId(managerId),
      status,
      createdAt: now,
      updatedAt: now,
    };
    const createdStore = await storesService.createStoreService(newStore);

}



export default { 
    getAllStores,
    postStores
};