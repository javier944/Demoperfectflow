import { Inputs } from "./Inputs.js";
import { isCalendarDate, parseDisplayDate } from "../utils/CalendarDate.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";

export class DateInput extends Inputs {
    constructor(options) {
        super({ ...options, type: "date" });
        this.update();
    }

    update(date) {
        const value = date || mexicoDates.dayKey(new Date());
        this.input.value = isCalendarDate(value) ? value : parseDisplayDate(value);
    }

    readDate() {
        return isCalendarDate(this.input.value) ? this.input.value : "";
    }
}
