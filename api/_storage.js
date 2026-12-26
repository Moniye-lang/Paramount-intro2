// Unified MongoDB storage layer (primary MONGODB_URI + mirrored backup MONGODB_URI_BACKUP).

import {
  getMongoConfig,
  readMenuFromMongo,
  upsertDishInMongo,
  patchDishInMongo,
  upsertCategoryInMongo,
  patchCategoryInMongo,
  reorderCategoriesInMongo,
  bulkImportMenuToMongo,
  readAdminsFromMongo,
  saveAdminToMongo,
  deleteAdminFromMongo,
} from "./_mongo.js";

export function getMenuStore() {
  const mongo = getMongoConfig();
  if (!mongo) return null;
  return {
    backend: "MongoDB",
    readMenu: () => readMenuFromMongo(mongo),
    upsertDish: (dish) => upsertDishInMongo(mongo, dish),
    patchDish: (id, fields) => patchDishInMongo(mongo, id, fields),
    upsertCategory: (cat) => upsertCategoryInMongo(mongo, cat),
    patchCategory: (id, fields) => patchCategoryInMongo(mongo, id, fields),
    reorderCategories: (orderedIds) => reorderCategoriesInMongo(mongo, orderedIds),
    bulkImport: (payload) => bulkImportMenuToMongo(mongo, payload),
  };
}

export function getAdminStore() {
  const mongo = getMongoConfig();
  if (!mongo) return null;
  return {
    backend: "MongoDB",
    read: () => readAdminsFromMongo(mongo),
    save: (username, record) => saveAdminToMongo(mongo, username, record),
    remove: (username) => deleteAdminFromMongo(mongo, username),
  };
}
