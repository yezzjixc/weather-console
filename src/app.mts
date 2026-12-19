// Часть 5. Консольное приложение: разбор команд и их выполнение.
import { loadMany } from "./api.mts";
import { describeError } from "./errors.mts";
import { addCity, cityLabel, rankByTemperature, removeCity, sameCity } from "./forecast.mts";
import { CompactFormatter, DetailedFormatter, formatCard, formatCurrent } from "./formatters.mts";
import type { City, CityWeather, Command, TemperatureUnit, WeatherProvider } from "./types.mts";
import { assertNever, formatTemperature, parseCoordinates } from "./units.mts";

/** Сколько дней показывает `forecast` без аргумента. */
export const DEFAULT_DAYS = 3;
/** Бесплатный прогноз OpenWeather — на 5 дней. */
export const MAX_DAYS = 5;

export const EMPTY_LIST_TEXT = "Список пуст. Добавьте город: add Москва";

export const HELP_TEXT = [
  "Команды:",
  "  add <город>       добавить город в список",
  "  remove <город>    убрать город из списка",
  "  list              показать список городов",
  "  show              погода сейчас во всех городах списка",
  "  top               рейтинг городов списка: где сейчас теплее",
  "  forecast [дней]   краткий прогноз по всем городам (1–5 дней, по умолчанию 3)",
  "  city <город>      погода сейчас и подробный прогноз для любого города",
  "  at <шир> <долг>   то же по координатам",
  "  units c|f         градусы Цельсия или Фаренгейта",
  "  help              эта справка",
  "  exit              выход",
].join("\n");

/**
 * Разбирает строку, введённую пользователем, в команду.
 * Чистая функция: ничего не печатает и никуда не ходит.
 *
 * Правила:
 *   - пробелы по краям и повторные пробелы между словами не важны;
 *   - первое слово — имя команды, регистр не важен ("ADD" то же, что "add");
 *   - всё остальное — аргумент; у городов он может состоять из нескольких
 *     слов: "add Нижний Новгород" → name: "Нижний Новгород".
 *
 *   ""                 → { type: "empty" }
 *   "add Москва"       → { type: "add", name: "Москва" }
 *   "remove Москва"    → { type: "remove", name: "Москва" }
 *   "city Казань"      → { type: "city", name: "Казань" }
 *   "add" (и remove, city без аргумента) → { type: "invalid", message: "..." }
 *   "forecast"         → { type: "forecast", days: DEFAULT_DAYS }
 *   "forecast 5"       → { type: "forecast", days: 5 }
 *   "forecast 0", "forecast 6", "forecast 2.5", "forecast abc" → { type: "invalid", message: "..." }
 *   "units c" / "units celsius"     → { type: "units", unit: "celsius" }
 *   "units f" / "units fahrenheit"  → { type: "units", unit: "fahrenheit" }
 *   "units", "units k"              → { type: "invalid", message: "..." }
 *   "at 55.75 37.62"   → { type: "at", coordinates: [55.75, 37.62] }  (parseCoordinates из части 1)
 *   "at 95 10", "at 55.75", "at a b" → { type: "invalid", message: "..." }
 *   "list", "show", "top", "help", "exit" → { type: "list" } и т. д.
 *   всё остальное      → { type: "unknown", input: <строка без пробелов по краям> }
 *
 * Текст message придумайте сами: он должен подсказывать, как написать команду правильно.
 *
 * Подсказка: line.trim().split(" ").filter((part) => part !== "").
 */
export function parseCommand(line: string): Command {
  const input = line.trim();
  const [first, ...args] = input.split(/\s+/);
  const type = first.toLowerCase();
  const argument = args.join(" ");

  switch (type) {
    case "":
      return { type: "empty" };
    case "add":
    case "remove":
    case "city":
      if (argument === "") {
        return { type: "invalid", message: `Укажите город, например: ${type} Москва` };
      }
      return { type, name: argument };
    case "forecast": {
      const days = argument === "" ? DEFAULT_DAYS : Number(argument);
      if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
        return { type: "invalid", message: `Укажите целое число дней от 1 до ${MAX_DAYS}, например: forecast 2` };
      }
      return { type, days };
    }
    case "units": {
      const unit = argument.toLowerCase();
      if (unit === "c" || unit === "celsius") {
        return { type, unit: "celsius" };
      }
      if (unit === "f" || unit === "fahrenheit") {
        return { type, unit: "fahrenheit" };
      }
      return { type: "invalid", message: "Выберите единицы: units c или units f" };
    }
    case "at": {
      const coordinates = args.length === 2 ? parseCoordinates(args[0], args[1]) : undefined;
      if (coordinates === undefined) {
        return { type: "invalid", message: "Укажите широту и долготу, например: at 55.75 37.62" };
      }
      return { type, coordinates };
    }
    case "list":
    case "show":
    case "top":
    case "help":
    case "exit":
      if (args.length > 0) {
        return { type: "invalid", message: `Введите ${type} без аргументов` };
      }
      return { type };
    default:
      return { type: "unknown", input };
  }
}

/**
 * Состояние программы и выполнение команд.
 * Класс ничего не печатает: `execute` ВОЗВРАЩАЕТ текст ответа, а печатает
 * его main.mts. Благодаря этому приложение можно проверить тестами.
 */
export class WeatherApp {
  private cityList: City[];
  private temperatureUnit: TemperatureUnit = "celsius";

  /**
   * @param provider источник данных — приложению неважно, сеть это или образец
   * @param cities   города, сохранённые с прошлого запуска
   */
  constructor(
    private readonly provider: WeatherProvider,
    cities: readonly City[] = [],
  ) {
    this.cityList = [...cities];
  }

  /** Копия списка городов: изменить внутренний массив снаружи нельзя. */
  get cities(): City[] {
    return [...this.cityList];
  }

  /** Текущие единицы температуры. */
  get unit(): TemperatureUnit {
    return this.temperatureUnit;
  }

  /**
   * Выполняет команду и возвращает текст ответа. Никогда не отклоняется:
   * любую ошибку источника превращает в текст через describeError.
   *
   * Сделайте `switch (command.type)` с `assertNever(command)` в `default`,
   * а каждую команду вынесите в приватный метод.
   *
   *   add      найти город (provider.findCity) и добавить в список (addCity из части 2):
   *              "Добавлен: Москва, RU"
   *              "Уже в списке: Москва, RU"       — если такой город уже есть (sameCity)
   *              текст describeError(error)       — если поиск не удался
   *   remove   убрать город по названию (removeCity):
   *              "Удалён: Москва"                 — название как в списке
   *              "Нет в списке: <что ввели>"
   *   list     нумерованный список подписей (cityLabel), по строке на город:
   *              "1. Москва, RU"
   *              пустой список → EMPTY_LIST_TEXT
   *   show     погода сейчас по ВСЕМ городам списка, параллельно
   *            (loadMany из части 3 + provider.getCurrent), по строке на город:
   *              "<cityLabel>: <formatCurrent(…, единицы)>"
   *              "<cityLabel>: <describeError(error)>"   — для города с ошибкой
   *              пустой список → EMPTY_LIST_TEXT
   *   top      текущая погода по всем городам, затем rankByTemperature (часть 2):
   *              "1. Владивосток  +7 °C"          — номер, название, два пробела, температура
   *            Города с ошибкой — после рейтинга: "<название>: <describeError>".
   *              пустой список → EMPTY_LIST_TEXT
   *   forecast прогноз по всем городам списка, параллельно (loadMany + provider.getForecast).
   *            От каждого прогноза берутся первые command.days дней, вид — CompactFormatter.
   *            Блоки городов разделяются пустой строкой ("\n\n").
   *            Для города с ошибкой вместо блока — "<cityLabel>: <describeError>".
   *              пустой список → EMPTY_LIST_TEXT
   *   city     найти город; в список он НЕ добавляется. Текущую погоду и прогноз
   *            запросите ОДНОВРЕМЕННО (Promise.all). Ответ:
   *              <formatCard(город, текущая погода, единицы)>
   *              (пустая строка)
   *              <DetailedFormatter: все дни прогноза>
   *            Любая ошибка → describeError.
   *   at       то же по координатам. Город соберите сами:
   *              { name: "55.75, 37.62", latitude: 55.75, longitude: 37.62 }
   *   units    запомнить единицы: "Единицы: °C" или "Единицы: °F".
   *            Они действуют на все следующие show, top, forecast, city, at.
   *   help     HELP_TEXT
   *   exit     "До встречи!"
   *   empty    ""  (пустая строка)
   *   invalid  command.message
   *   unknown  "Неизвестная команда: <input>. Список команд: help"
   */
  async execute(command: Command): Promise<string> {
    try {
      switch (command.type) {
        case "add":
          return await this.add(command.name);
        case "remove":
          return this.remove(command.name);
        case "list":
          return this.list();
        case "show":
          return await this.show();
        case "top":
          return await this.top();
        case "forecast":
          return await this.forecast(command.days);
        case "city": {
          const city = await this.provider.findCity(command.name);
          return await this.details(city);
        }
        case "at": {
          const [latitude, longitude] = command.coordinates;
          return await this.details({ name: `${latitude}, ${longitude}`, latitude, longitude });
        }
        case "units":
          return this.setUnit(command.unit);
        case "help":
          return HELP_TEXT;
        case "exit":
          return "До встречи!";
        case "empty":
          return "";
        case "invalid":
          return command.message;
        case "unknown":
          return `Неизвестная команда: ${command.input}. Список команд: help`;
        default:
          return assertNever(command);
      }
    } catch (error) {
      return describeError(error);
    }
  }

  private async add(name: string): Promise<string> {
    const city = await this.provider.findCity(name);
    const existing = this.cityList.find((item) => sameCity(item, city));
    if (existing) {
      return `Уже в списке: ${cityLabel(existing)}`;
    }
    this.cityList = addCity(this.cityList, city);
    return `Добавлен: ${cityLabel(city)}`;
  }

  private remove(name: string): string {
    const query = name.trim().toLowerCase();
    const city = this.cityList.find((item) => item.name.trim().toLowerCase() === query);
    if (!city) {
      return `Нет в списке: ${name}`;
    }
    this.cityList = removeCity(this.cityList, name);
    return `Удалён: ${city.name}`;
  }

  private list(): string {
    if (this.cityList.length === 0) {
      return EMPTY_LIST_TEXT;
    }
    return this.cityList.map((city, index) => `${index + 1}. ${cityLabel(city)}`).join("\n");
  }

  private async show(): Promise<string> {
    if (this.cityList.length === 0) {
      return EMPTY_LIST_TEXT;
    }
    const results = await loadMany(this.cityList, (city) => this.provider.getCurrent(city));
    const lines = results.map((result) => {
      const text = result.status === "ok" ? formatCurrent(result.value, this.unit) : describeError(result.error);
      return `${cityLabel(result.city)}: ${text}`;
    });
    return lines.join("\n");
  }

  private async top(): Promise<string> {
    if (this.cityList.length === 0) {
      return EMPTY_LIST_TEXT;
    }
    const results = await loadMany(this.cityList, (city) => this.provider.getCurrent(city));
    const weather: CityWeather[] = [];
    const errors: string[] = [];
    for (const result of results) {
      if (result.status === "ok") {
        weather.push({ city: result.city, current: result.value });
      } else {
        errors.push(`${result.city.name}: ${describeError(result.error)}`);
      }
    }

    const ranking = rankByTemperature(weather).map(({ city, current }, index) => {
      const temperature = formatTemperature(current.temperature, this.unit);
      return `${index + 1}. ${city.name}  ${temperature}`;
    });
    return [...ranking, ...errors].join("\n");
  }

  private async forecast(days: number): Promise<string> {
    if (this.cityList.length === 0) {
      return EMPTY_LIST_TEXT;
    }
    const formatter = new CompactFormatter(this.unit);
    const results = await loadMany(this.cityList, (city) => this.provider.getForecast(city));
    const blocks = results.map((result) => {
      if (result.status === "error") {
        return `${cityLabel(result.city)}: ${describeError(result.error)}`;
      }
      return formatter.format({ city: result.city, days: result.value.slice(0, days) });
    });
    return blocks.join("\n\n");
  }

  private async details(city: City): Promise<string> {
    const [current, days] = await Promise.all([
      this.provider.getCurrent(city),
      this.provider.getForecast(city),
    ]);
    const card = formatCard(city, current, this.unit);
    const forecast = new DetailedFormatter(this.unit).format({ city, days });
    return `${card}\n\n${forecast}`;
  }

  private setUnit(unit: TemperatureUnit): string {
    this.temperatureUnit = unit;
    return unit === "celsius" ? "Единицы: °C" : "Единицы: °F";
  }
}
