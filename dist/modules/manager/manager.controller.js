import { getAuthUserOrThrow } from '../../middlewares/auth.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/http.js';
import { managerService } from './manager.service.js';
const getOverview = asyncHandler(async (req, res) => {
    const authUser = getAuthUserOrThrow(req);
    const overview = await managerService.getOverview(authUser);
    return sendSuccess(res, overview);
});
export const managerController = {
    getOverview,
};
export default managerController;
