from pathlib import Path
from random import choice, randint

import torch
from faker import Faker
from PIL import Image, ImageDraw, ImageFont
from diffusers import AutoPipelineForText2Image

COUNT = 100
OUTPUT_DIR = "mugshots"

Path(OUTPUT_DIR).mkdir(exist_ok=True)

fake = Faker()

print("Loading SDXL-Turbo pipeline...")
pipe = AutoPipelineForText2Image.from_pretrained(
    "stabilityai/sdxl-turbo",
    torch_dtype=torch.float16,
    variant="fp16"
).to("cuda")

# Robust font loading across different operating systems
def load_fonts():
    try:
        font_big = ImageFont.truetype("DejaVuSans.ttf", 28)
        font_small = ImageFont.truetype("DejaVuSans.ttf", 22)
    except IOError:
        try:
            font_big = ImageFont.truetype("arial.ttf", 28)
            font_small = ImageFont.truetype("arial.ttf", 22)
        except IOError:
            font_big = ImageFont.load_default()
            font_small = ImageFont.load_default()
    return font_big, font_small

font_big, font_small = load_fonts()

def create_identity():
    return {
        "name": fake.name().upper(),
        "dob": str(fake.date_of_birth(minimum_age=18, maximum_age=80)),
        "booking": f"BK-{randint(100000, 999999)}",
        "case": f"{randint(10, 99)}-{randint(10000, 99999)}",
        "height": f"{randint(150, 200)} CM",
        "weight": f"{randint(50, 120)} KG",
        "eyes": fake.random_element(["BLUE", "GREEN", "BROWN", "HAZEL"])
    }

# Feature pools for diverse face generation
GENDERS = ["man", "woman"]
AGES = ["young adult", "middle-aged", "mature adult", "elderly"]
ETHNICITIES = ["Caucasian", "Black", "Hispanic", "Asian", "South Asian", "Middle Eastern", "Mixed race"]
HAIR_STYLES = [
    "short buzzcut hair", "long curly hair", "straight shoulder-length hair", 
    "bald head", "braided hair", "wavy bob haircut", "receding hairline hair", "afro hairstyle"
]
FACIAL_HAIR_OPTIONS = ["clean-shaven", "full beard", "mustache", "goatee", "light stubble"]
ACCESSORIES_MARKS = [
    "wearing wire-rimmed glasses", "wearing thick black framed glasses", 
    "with a small scar on the eyebrow", "with a subtle facial birthmark", "no extra marks", "wearing reading glasses"
]

for i in range(COUNT):
    # Randomly select diverse traits for this iteration
    gender = choice(GENDERS)
    age = choice(AGES)
    ethnicity = choice(ETHNICITIES)
    hair = choice(HAIR_STYLES)
    facial_hair = choice(FACIAL_HAIR_OPTIONS) if gender == "man" else "clean-shaven"
    mark = choice(ACCESSORIES_MARKS)

    # Build dynamic prompt for diversity
    prompt = (
        f"close-up mugshot photo of one single {age} {ethnicity} {gender}, "
        f"{hair}, {facial_hair}, {mark}, "
        "looking straight ahead at camera, neutral expression, "
        "solid flat grey background, studio lighting, photorealistic"
    )

    negative_prompt = (
        "diptych, triptych, split screen, multiple angles, multiple people, "
        "multiple faces, side by side, collage, grid, frame, border, "
        "cartoon, anime, drawing, illustration, blurry"
    )

    face = pipe(
        prompt=prompt,
        negative_prompt=negative_prompt,
        num_inference_steps=4,
        guidance_scale=0.0,
        width=512,
        height=768
    ).images[0]

    # Resize face to fit the upper portion of the master canvas cleanly
    face = face.resize((700, 680))

    person = create_identity()

    # Create master canvas: 900px wide x 1150px high
    canvas = Image.new(
        "RGB",
        (900, 1150),
        (230, 230, 230)
    )

    # Paste face centered horizontally (100px left margin)
    canvas.paste(face, (100, 30))

    draw = ImageDraw.Draw(canvas)

    # Draw white text box background for tombstone record info clarity
    draw.rectangle(
        (40, 730, 860, 1110),
        fill=(255, 255, 255),
        outline="black",
        width=3
    )

    y = 750

    fields = [
        f"NAME: {person['name']}",
        f"DOB: {person['dob']}",
        f"BOOKING: {person['booking']}",
        f"CASE: {person['case']}",
        f"HEIGHT: {person['height']}",
        f"WEIGHT: {person['weight']}",
        f"EYES: {person['eyes']}",
    ]

    for field in fields:
        draw.text(
            (60, y),
            field,
            fill="black",
            font=font_big
        )
        y += 38

    draw.text(
        (60, 1060),
        "SYNTHETIC TEST RECORD - FOR OCR & RECOGNITION TESTING",
        fill="black",
        font=font_small
    )

    outfile = f"{OUTPUT_DIR}/mugshot_{i:06d}.jpg"
    canvas.save(outfile, quality=95)
    print(f"Saved {outfile}")

print("Done generating diverse dataset!")