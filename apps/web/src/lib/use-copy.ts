"use client";

import * as React from "react";
import { disabledCopy, errorCopy, outsideDisabledCopy, outsideErrorCopy } from "@/lib/reason-copy";

const STUDIO = { errorCopy, disabledCopy };
const OUTSIDE = { errorCopy: outsideErrorCopy, disabledCopy: outsideDisabledCopy };

const CopyContext = React.createContext(STUDIO);

/** Around the portal and the share page, whose readers are not told about the studio's bills. */
export const OutsideCopy = ({ children }: { children: React.ReactNode }) =>
  React.createElement(CopyContext.Provider, { value: OUTSIDE }, children);

/** `errorCopy` and `disabledCopy` in the words for whoever is reading. For what staff share with clients and guests. */
export const useCopy = () => React.useContext(CopyContext);
