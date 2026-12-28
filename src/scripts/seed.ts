import 'dotenv/config';
import { auth } from '../config/auth.ts';
import db, { mongoClient } from '../config/db.ts';
import { storesCollection } from '../modules/stores/stores.model.ts';
import { categoriesCollection } from '../modules/categories/categories.model.ts';
import { productsCollection, normalizeProductName } from '../modules/products/products.model.ts';
import { ObjectId } from 'mongodb';

async function seed() {
  try {
    await mongoClient.connect();
    console.log('Connected to MongoDB');

    const userCol = db.collection('user');
    
    // 1. Create Admin
    console.log('Creating Admin...');
    const adminEmail = 'admin@greenbasket.com';
    let admin = await userCol.findOne({ email: adminEmail });
    if (!admin) {
      await auth.api.signUpEmail({
        body: {
          email: adminEmail,
          password: 'Password123',
          name: 'System Admin',
        }
      });
      await userCol.updateOne({ email: adminEmail }, { $set: { role: 'ADMIN' } });
      admin = await userCol.findOne({ email: adminEmail });
      console.log('Admin created.');
    } else {
      console.log('Admin already exists.');
    }

    // 2. Create Manager
    console.log('Creating Manager...');
    const managerEmail = 'manager@greenbasket.com';
    let manager = await userCol.findOne({ email: managerEmail });
    if (!manager) {
      await auth.api.signUpEmail({
        body: {
          email: managerEmail,
          password: 'Password123',
          name: 'Store Manager',
        }
      });
      await userCol.updateOne({ email: managerEmail }, { $set: { role: 'STORE_MANAGER' } });
      manager = await userCol.findOne({ email: managerEmail });
      console.log('Manager created.');
    } else {
      console.log('Manager already exists.');
    }

    // 3. Create Customer
    console.log('Creating Customer...');
    const customerEmail = 'customer@greenbasket.com';
    let customer = await userCol.findOne({ email: customerEmail });
    if (!customer) {
      await auth.api.signUpEmail({
        body: {
          email: customerEmail,
          password: 'Password123',
          name: 'Happy Customer',
        }
      });
      customer = await userCol.findOne({ email: customerEmail });
      console.log('Customer created.');
    } else {
      console.log('Customer already exists.');
    }

    // 4. Create Store
    console.log('Creating Store...');
    let store = await storesCollection.findOne({ slug: 'main-store' });
    if (!store) {
      const storeDoc = {
        name: 'Main Store',
        slug: 'main-store',
        description: 'Primary GreenBasket branch.',
        address: '123 Green St, Veggie City',
        contactNumber: '+1234567890',
        managerId: manager!._id,
        status: 'ACTIVE' as const,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const result = await storesCollection.insertOne(storeDoc);
      store = { ...storeDoc, _id: result.insertedId };
      
      // Assign store to manager
      await userCol.updateOne({ _id: manager!._id }, { $set: { assignedStoreId: store._id.toHexString() } });
      console.log('Store created.');
    } else {
      console.log('Store already exists.');
    }

    // 5. Create Categories
    console.log('Creating Categories...');
    const categoriesData = [
      { name: 'Fruits', slug: 'fruits', description: 'Fresh fruits', imageUrl: 'https://images.unsplash.com/photo-1619566636858-adf3ef46400b?auto=format&fit=crop&q=80&w=400' },
      { name: 'Vegetables', slug: 'vegetables', description: 'Fresh vegetables', imageUrl: 'https://images.unsplash.com/photo-1566385101042-1a000c1267c4?auto=format&fit=crop&q=80&w=400' },
      { name: 'Dairy', slug: 'dairy', description: 'Milk and cheese', imageUrl: 'https://images.unsplash.com/photo-1550583724-1255818c0533?auto=format&fit=crop&q=80&w=400' },
      { name: 'Bakery', slug: 'bakery', description: 'Bread and pastries', imageUrl: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&q=80&w=400' },
    ];

    const categoryIds: Record<string, ObjectId> = {};
    for (const cat of categoriesData) {
      let existing = await categoriesCollection.findOne({ slug: cat.slug });
      if (!existing) {
        const doc = {
          ...cat,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        const res = await categoriesCollection.insertOne(doc);
        categoryIds[cat.slug] = res.insertedId;
      } else {
        categoryIds[cat.slug] = existing._id;
      }
    }
    console.log('Categories synced.');

    // 6. Create Products
    console.log('Creating Products...');
    const productsData = [
      {
        name: 'Red Apple',
        description: 'Sweet and crunchy red apples.',
        categoryId: categoryIds['fruits'],
        unit: 'kg' as const,
        regularPriceMinor: 250, // 2.50
        discountedPriceMinor: 200, // 2.00
        stockQuantity: 100,
        image: { url: 'https://images.unsplash.com/photo-1560806887-1e4cd0b6cbd6?auto=format&fit=crop&q=80&w=400' },
      },
      {
        name: 'Organic Banana',
        description: 'Fresh organic bananas.',
        categoryId: categoryIds['fruits'],
        unit: 'dozen' as const,
        regularPriceMinor: 150,
        discountedPriceMinor: null,
        stockQuantity: 50,
        image: { url: 'https://images.unsplash.com/photo-1571771894821-ad9b5886619d?auto=format&fit=crop&q=80&w=400' },
      },
      {
        name: 'Fresh Carrots',
        description: 'Crispy orange carrots.',
        categoryId: categoryIds['vegetables'],
        unit: 'kg' as const,
        regularPriceMinor: 120,
        discountedPriceMinor: 100,
        stockQuantity: 80,
        image: { url: 'https://images.unsplash.com/photo-1598170845058-32b9d6a5da37?auto=format&fit=crop&q=80&w=400' },
      },
      {
        name: 'Whole Milk',
        description: 'Pasteurized whole milk.',
        categoryId: categoryIds['dairy'],
        unit: 'liter' as const,
        regularPriceMinor: 180,
        discountedPriceMinor: null,
        stockQuantity: 40,
        image: { url: 'https://images.unsplash.com/photo-1563636619-e9107da5a1bb?auto=format&fit=crop&q=80&w=400' },
      },
      {
        name: 'Sourdough Bread',
        description: 'Freshly baked sourdough.',
        categoryId: categoryIds['bakery'],
        unit: 'piece' as const,
        regularPriceMinor: 350,
        discountedPriceMinor: 300,
        stockQuantity: 20,
        image: { url: 'https://images.unsplash.com/photo-1585478259715-876a6a81fc08?auto=format&fit=crop&q=80&w=400' },
      },
    ];

    for (const prod of productsData) {
      const normalizedName = normalizeProductName(prod.name);
      let existing = await productsCollection.findOne({ normalizedName, storeId: store!._id });
      if (!existing) {
        await productsCollection.insertOne({
          ...prod,
          storeId: store!._id,
          normalizedName,
          lowStockThreshold: 5,
          isActive: true,
          isFeatured: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }
    }
    console.log('Products synced.');

    console.log('Seeding completed successfully!');
  } catch (error) {
    console.error('Seeding failed:', error);
  } finally {
    await mongoClient.close();
  }
}

seed();
