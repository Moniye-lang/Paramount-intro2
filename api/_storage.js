// Unified storage layer backed by MongoDB (via MONGODB_URI).

import {
  getMongoConfig,
  readImagesFromMongo,
  writeImagesToMongo,
  readAdminsFromMongo,
  saveAdminToMongo,
  deleteAdminFromMongo,
} from "./_mongo.js";

export function getMenuStore() {
  const mongo = getMongoConfig();
  if (!mongo) return null;
  return {
    backend: "MongoDB",
    read: () => readImagesFromMongo(mongo),
    write: (updates, replaceAll) => writeImagesToMongo(mongo, updates, replaceAll),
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
