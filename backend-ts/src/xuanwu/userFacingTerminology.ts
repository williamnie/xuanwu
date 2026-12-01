import { bt } from "../i18n/text.ts";
export const XUANWU_USER_FACING_TERMS = () => (Object.freeze({
  guardian: "Guardian",
  product: bt("b.xuanwu.userFacingTerminology.1"),
  productLatin: "Xuanwu",
  runner: "Runner",
  supervisor: "Xuanwu Supervisor",
  supervisorShort: "Supervisor"
}));

export const SUPERVISOR_NOTIFICATION_PREFIX = () => (`${XUANWU_USER_FACING_TERMS().product} ${XUANWU_USER_FACING_TERMS().supervisorShort}`);
