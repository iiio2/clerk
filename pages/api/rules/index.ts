import { methodHandler } from "@/lib/api";
import { loadAllRules } from "@/lib/rules";

export default methodHandler({
  async GET(_req, res) {
    const rules = await loadAllRules();
    res.status(200).json({ rules });
  },
});
