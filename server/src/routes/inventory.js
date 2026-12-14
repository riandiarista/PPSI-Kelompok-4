import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { authorize } from "../middleware/authorize.js";
import { ACCESS } from "../constants/roles.js";
import { handleUploadExcel, handleUploadSingle } from "../middleware/upload.js";
import * as inventoryController from "../controllers/inventoryController.js";

const router = Router();

router.use(authenticate);


router.get(
  "/categories",
  authorize(...ACCESS.lihatBarang),
  inventoryController.getCategories
);

router.get(
  "/categories/:id",
  authorize(...ACCESS.lihatBarang),
  inventoryController.getCategoryById
);

router.post(
  "/categories",
  authorize(...ACCESS.kelolaKategori),
  inventoryController.createCategory
);

router.put(
  "/categories/:id",
  authorize(...ACCESS.kelolaKategori),
  inventoryController.updateCategory
);

router.delete(
  "/categories/:id",
  authorize(...ACCESS.kelolaKategori),
  inventoryController.deleteCategory
);


router.get(
  "/items",
  authorize(...ACCESS.lihatBarang),
  inventoryController.getItems
);


router.get(
  "/items/export",
  authorize(...ACCESS.kelolaBarang),
  inventoryController.exportItems
);

router.get(
  "/report/export",
  authorize(...ACCESS.lihatLaporan),
  inventoryController.exportInventoryReport
);

router.get(
  "/import/template",
  authorize(...ACCESS.kelolaBarang),
  inventoryController.downloadImportTemplate
);

router.post(
  "/import",
  authorize(...ACCESS.kelolaBarang),
  handleUploadExcel("file"),
  inventoryController.importItems
);

router.get(
  "/items/:id",
  authorize(...ACCESS.lihatBarang),
  inventoryController.getItemById
);

router.post(
  "/upload",
  authorize(...ACCESS.kelolaBarang),
  handleUploadSingle("image"),
  inventoryController.uploadItemPhoto
);

router.post(
  "/items",
  authorize(...ACCESS.kelolaBarang),
  handleUploadSingle("image"),
  inventoryController.createItem
);

router.put(
  "/items/:id",
  authorize(...ACCESS.kelolaBarang),
  handleUploadSingle("image"),
  inventoryController.updateItem
);

router.patch(
  "/items/:id/status",
  authorize(...ACCESS.kelolaBarang),
  inventoryController.toggleItemActive
);

export default router;

