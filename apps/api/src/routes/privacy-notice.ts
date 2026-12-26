// The words a lab starts its patient privacy notice from (REQ-PAT-02, D-35,
// D-87). A draft for Security and the lawyer to check before real patients (G1).
// The lab is responsible for what it tells patients, so it must publish its own
// version before it can register anyone.
import type { NoticeSections } from '@labflow/contracts';

export function noticeTemplate(lab: {
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
}): NoticeSections {
  const reach = [lab.phone, lab.email].filter(Boolean).join(' or ') || 'the front desk';
  return {
    whoWeAre: `${lab.name} is a medical laboratory. We decide how your information is used, and we are responsible for keeping it safe.\nTo ask a question about your information, contact us: ${reach}.`,
    whatWeCollect:
      'Your name, date of birth or age, sex, phone number and where you live. Your email, next of kin and identity number, if you give them.\nThe tests you have, your results, and what you pay.\nWe use this to do your tests, give you the right results, bill you and keep the records the law asks for.',
    whoSees:
      'Staff of this laboratory, each only as far as their work needs. The company that runs our computer system, which stores the information for us and may not use it for anything else.\nWe do not sell your information.',
    providerLine:
      'If a doctor, clinic or hospital asked for your tests, we send the results back to them. If you do not want that, tell us before your sample is taken.',
    howLong:
      'We keep health and payment records for as long as the law asks. After that they are deleted.',
    yourRights:
      'You can ask to see your information, to have a mistake corrected, or to object to how we use it. Some records must be kept by law even if you object.\nIf you are not happy with our answer, you can complain to the Office of the Data Protection Commissioner.',
  };
}
